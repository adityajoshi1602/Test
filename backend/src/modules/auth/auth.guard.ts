import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../../common/config/env.js';
import { Errors } from '../../common/errors/index.js';
import { verifyAccessToken } from './auth.service.js';

export type UserRole = 'ADMIN' | 'STUDENT';

export interface AuthUser {
  id: string;
  role: UserRole;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

const devHeadersSchema = z.object({
  'x-user-id': z.string().uuid(),
  'x-user-role': z.enum(['ADMIN', 'STUDENT']),
});

/**
- Temporary dev auth guard for Dev 1.
- Dev 2 will replace this implementation with real JWT verification via `jose`
- without changing any downstream route handlers.
 */
export async function authenticate(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const authHeader = request.headers.authorization;
  if (authHeader) {
    if (!authHeader.startsWith('Bearer ')) {
      throw Errors.unauthorized(
        'MISSING_BEARER_TOKEN',
        'Authorization header with Bearer token is required',
      );
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      throw Errors.unauthorized('MISSING_BEARER_TOKEN', 'Bearer token cannot be empty');
    }

    request.user = await verifyAccessToken(token);
    return;
  }

  if (env.NODE_ENV !== 'production') {
    const parsed = devHeadersSchema.safeParse(request.headers);
    if (parsed.success) {
      request.user = {
        id: parsed.data['x-user-id'],
        role: parsed.data['x-user-role'],
      };
      return;
    }
  }

  throw Errors.unauthorized(
    'MISSING_BEARER_TOKEN',
    'Authorization header with Bearer token is required',
  );
}

export function authorize(...allowedRoles: UserRole[]) {
  return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    if (!request.user) {
      throw Errors.unauthorized();
    }
    if (!allowedRoles.includes(request.user.role)) {
      throw Errors.forbidden(
        'INSUFFICIENT_ROLE',
        `Role ${request.user.role} is not permitted to access this resource`,
      );
    }
  };
}