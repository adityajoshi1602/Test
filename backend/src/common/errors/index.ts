import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details: unknown;

  constructor(statusCode: number, code: string, message: string, details: unknown = null) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Error.captureStackTrace(this, this.constructor);
  }
}

export const Errors = {
  badRequest: (code: string, message: string, details: unknown = null) =>
    new AppError(400, code, message, details),
  unauthorized: (code = 'UNAUTHORIZED', message = 'Authentication required') =>
    new AppError(401, code, message),
  forbidden: (code = 'FORBIDDEN', message = 'You do not have permission to perform this action') =>
    new AppError(403, code, message),
  notFound: (code = 'NOT_FOUND', message = 'Requested resource was not found') =>
    new AppError(404, code, message),
  conflict: (code = 'CONFLICT', message = 'Resource state conflict', details: unknown = null) =>
    new AppError(409, code, message, details),
  unprocessable: (code = 'UNPROCESSABLE_ENTITY', message: string, details: unknown = null) =>
    new AppError(422, code, message, details),
  internal: (message = 'Internal server error') =>
    new AppError(500, 'INTERNAL_SERVER_ERROR', message),
};

export function globalErrorHandler(
  error: FastifyError | AppError | ZodError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  if (error instanceof AppError) {
    request.log.warn({ err: error, code: error.code }, error.message);
    void reply.status(error.statusCode).send({
      error: {
        code: error.code,
        message: error.message,
        details: error.details,
      },
    });
    return;
  }

  if (error instanceof ZodError) {
    void reply.status(400).send({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        details: error.flatten(),
      },
    });
    return;
  }

  const fastifyErr = error as FastifyError;
  if (typeof fastifyErr.statusCode === 'number' && fastifyErr.statusCode >= 400 && fastifyErr.statusCode < 500) {
    void reply.status(fastifyErr.statusCode).send({
      error: {
        code: fastifyErr.code ?? 'BAD_REQUEST',
        message: fastifyErr.message,
        details: null,
      },
    });
    return;
  }

  request.log.error({ err: error }, 'Unhandled server error');
  void reply.status(500).send({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred',
      details: null,
    },
  });
}
