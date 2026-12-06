import '@fastify/cookie';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { env } from '../../common/config/env.js';
import { Errors } from '../../common/errors/index.js';
import { authenticate } from './auth.guard.js';
import {
  registerStudent,
  loginUser,
  rotateRefreshToken,
  logoutSession,
  getUserProfile,
} from './auth.service.js';

const REFRESH_COOKIE_NAME = 'refreshToken';

const registerBodySchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  fullName: z.string().min(2).max(150),
});

const loginBodySchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(128),
});

function setRefreshCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/api/v1/auth',
    maxAge: env.REFRESH_TOKEN_TTL_SECONDS,
  });
}

function clearRefreshCookie(reply: FastifyReply): void {
  reply.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/api/v1/auth',
  });
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/auth/register',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
        },
      },
    },
    async (request, reply) => {
      const body = registerBodySchema.parse(request.body);
      const { user, accessToken, rawRefreshToken } = await registerStudent(body);
      setRefreshCookie(reply, rawRefreshToken);
      return reply.status(201).send({ user, accessToken });
    },
  );

  app.post(
    '/auth/login',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
        },
      },
    },
    async (request, reply) => {
      const body = loginBodySchema.parse(request.body);
      const { user, accessToken, rawRefreshToken } = await loginUser(body);
      setRefreshCookie(reply, rawRefreshToken);
      return reply.status(200).send({ user, accessToken });
    },
  );

  app.post('/auth/refresh', async (request, reply) => {
    const rawToken = request.cookies?.[REFRESH_COOKIE_NAME];
    if (!rawToken) {
      throw Errors.unauthorized('MISSING_REFRESH_TOKEN', 'Refresh cookie not provided');
    }

    const { accessToken, rawRefreshToken } = await rotateRefreshToken(rawToken);
    setRefreshCookie(reply, rawRefreshToken);
    return reply.status(200).send({ accessToken });
  });

  app.post('/auth/logout', async (request, reply) => {
    const rawToken = request.cookies?.[REFRESH_COOKIE_NAME];
    await logoutSession(rawToken);
    clearRefreshCookie(reply);
    return reply.status(200).send({ status: 'logged_out' });
  });

  app.get(
    '/auth/me',
    {
      preHandler: [authenticate],
    },
    async (request, reply) => {
      const profile = await getUserProfile(request.user!.id);
      return reply.status(200).send({ user: profile });
    },
  );
}