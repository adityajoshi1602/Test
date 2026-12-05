import crypto from 'node:crypto';
import argon2 from 'argon2';
import { SignJWT, jwtVerify } from 'jose';
import { eq } from 'drizzle-orm';
import { db } from '../../common/db/index.js';
import { users } from '../../common/db/schema.js';
import { redis } from '../../common/redis/index.js';
import { env } from '../../common/config/env.js';
import { Errors } from '../../common/errors/index.js';
import type { UserRole } from './auth.guard.js';

const jwtSecretKey = new TextEncoder().encode(env.JWT_SECRET);

interface RefreshRecord {
  userId: string;
  role: UserRole;
  used: boolean;
}

const refreshKey = (tokenHash: string) => `refresh:${tokenHash}`;
const userSessionsKey = (userId: string) => `user_refresh:${userId}`;

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function generateOpaqueToken(): string {
  return crypto.randomBytes(48).toString('base64url');
}

export async function signAccessToken(userId: string, role: UserRole): Promise<string> {
  return new SignJWT({ role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(env.JWT_ACCESS_TTL)
    .sign(jwtSecretKey);
}

export async function verifyAccessToken(token: string): Promise<{ id: string; role: UserRole }> {
  try {
    const { payload } = await jwtVerify(token, jwtSecretKey, {
      algorithms: ['HS256'],
    });

    if (
      typeof payload.sub !== 'string' ||
      (payload.role !== 'ADMIN' && payload.role !== 'STUDENT')
    ) {
      throw Errors.unauthorized('INVALID_TOKEN', 'Malformed token claims');
    }

    return {
      id: payload.sub,
      role: payload.role,
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AppError') {
      throw err;
    }
    throw Errors.unauthorized('INVALID_TOKEN', 'Access token is invalid or expired');
  }
}

async function issueSessionTokens(userId: string, role: UserRole) {
  const accessToken = await signAccessToken(userId, role);
  const rawRefreshToken = generateOpaqueToken();
  const tokenHash = hashToken(rawRefreshToken);

  const record: RefreshRecord = { userId, role, used: false };

  const pipeline = redis.pipeline();
  pipeline.set(refreshKey(tokenHash), JSON.stringify(record), 'EX', env.REFRESH_TOKEN_TTL_SECONDS);
  pipeline.sadd(userSessionsKey(userId), tokenHash);
  pipeline.expire(userSessionsKey(userId), env.REFRESH_TOKEN_TTL_SECONDS);
  await pipeline.exec();

  return { accessToken, rawRefreshToken };
}

export async function revokeAllUserSessions(userId: string): Promise<void> {
  const hashes = await redis.smembers(userSessionsKey(userId));
  const pipeline = redis.pipeline();
  for (const h of hashes) {
    pipeline.del(refreshKey(h));
  }
  pipeline.del(userSessionsKey(userId));
  await pipeline.exec();
}

export async function registerStudent(input: {
  email: string;
  password: string;
  fullName: string;
}) {
  const normalizedEmail = input.email.trim().toLowerCase();

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (existing.length > 0) {
    throw Errors.conflict('EMAIL_ALREADY_REGISTERED', 'An account with this email already exists');
  }

  const passwordHash = await argon2.hash(input.password, {
    type: argon2.argon2id,
  });

  const [created] = await db
    .insert(users)
    .values({
      email: normalizedEmail,
      passwordHash,
      fullName: input.fullName.trim(),
      role: 'STUDENT',
    })
    .returning({
      id: users.id,
      email: users.email,
      fullName: users.fullName,
      role: users.role,
      createdAt: users.createdAt,
    });

  if (!created) {
    throw Errors.internal('Failed to create user account');
  }

  const { accessToken, rawRefreshToken } = await issueSessionTokens(created.id, created.role);

  return {
    user: {
      id: created.id,
      email: created.email,
      fullName: created.fullName,
      role: created.role,
      createdAt: created.createdAt.toISOString(),
    },
    accessToken,
    rawRefreshToken,
  };
}

export async function loginUser(input: { email: string; password: string }) {
  const normalizedEmail = input.email.trim().toLowerCase();

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (!user) {
    throw Errors.unauthorized('INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const valid = await argon2.verify(user.passwordHash, input.password);
  if (!valid) {
    throw Errors.unauthorized('INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const { accessToken, rawRefreshToken } = await issueSessionTokens(user.id, user.role);

  return {
    user: {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
    },
    accessToken,
    rawRefreshToken,
  };
}

export async function rotateRefreshToken(rawRefreshToken: string) {
  const tokenHash = hashToken(rawRefreshToken);
  const key = refreshKey(tokenHash);
  const rawRecord = await redis.get(key);

  if (!rawRecord) {
    throw Errors.unauthorized('INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired');
  }

  const record = JSON.parse(rawRecord) as RefreshRecord;

  if (record.used) {
    await revokeAllUserSessions(record.userId);
    throw Errors.unauthorized(
      'REFRESH_TOKEN_REUSE_DETECTED',
      'Session compromised; all sessions have been revoked',
    );
  }

  const ttl = await redis.ttl(key);
  record.used = true;
  await redis.set(key, JSON.stringify(record), 'EX', Math.max(ttl, 60));

  const { accessToken, rawRefreshToken: nextRefreshToken } = await issueSessionTokens(
    record.userId,
    record.role,
  );

  return {
    accessToken,
    rawRefreshToken: nextRefreshToken,
  };
}

export async function logoutSession(rawRefreshToken: string | undefined): Promise<void> {
  if (!rawRefreshToken) return;

  const tokenHash = hashToken(rawRefreshToken);
  const rawRecord = await redis.get(refreshKey(tokenHash));
  if (rawRecord) {
    const record = JSON.parse(rawRecord) as RefreshRecord;
    await redis.srem(userSessionsKey(record.userId), tokenHash);
  }
  await redis.del(refreshKey(tokenHash));
}

export async function getUserProfile(userId: string) {
  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      fullName: users.fullName,
      role: users.role,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!user) {
    throw Errors.notFound('USER_NOT_FOUND', 'User account not found');
  }

  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
  };
}