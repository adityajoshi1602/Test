import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Errors } from '../../common/errors/index.js';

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
 * Temporary dev auth guard for Dev 1.
 * Dev 2 will replace this implementation with real JWT verification via `jose`
 * without changing any downstream route handlers.
 */
export async function authenticate(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const parsed = devHeadersSchema.safeParse(request.headers);
  if (!parsed.success) {
    throw Errors.unauthorized(
      'MISSING_AUTH_HEADERS',
      'Provide valid x-user-id (UUID) and x-user-role (ADMIN | STUDENT) headers',
    );
  }

  request.user = {
    id: parsed.data['x-user-id'],
    role: parsed.data['x-user-role'],
  };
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
