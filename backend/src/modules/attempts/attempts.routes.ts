import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, authorize } from '../auth/auth.guard.js';
import { syncAttemptSchema } from '../../common/schemas/index.js';
import { startAttempt, syncAttempt, submitAttempt } from './attempts.service.js';

const testIdParamSchema = z.object({
  testId: z.string().uuid(),
});

const attemptIdParamSchema = z.object({
  attemptId: z.string().uuid(),
});

export async function attemptsRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/tests/:testId/start',
    {
      preHandler: [authenticate, authorize('STUDENT')],
    },
    async (request, reply) => {
      const { testId } = testIdParamSchema.parse(request.params);
      const result = await startAttempt(testId, request.user!.id);
      return reply.status(result.resumed ? 200 : 201).send(result);
    },
  );

  app.post(
    '/attempts/:attemptId/sync',
    {
      preHandler: [authenticate, authorize('STUDENT')],
      config: {
        rateLimit: {
          max: 120,
          timeWindow: '1 minute',
        },
      },
    },
    async (request, reply) => {
      const { attemptId } = attemptIdParamSchema.parse(request.params);
      const body = syncAttemptSchema.parse(request.body);
      const result = await syncAttempt(attemptId, request.user!.id, body);
      return reply.status(200).send(result);
    },
  );

  app.post(
    '/attempts/:attemptId/submit',
    {
      preHandler: [authenticate, authorize('STUDENT')],
    },
    async (request, reply) => {
      const { attemptId } = attemptIdParamSchema.parse(request.params);
      const result = await submitAttempt(attemptId, request.user!.id);
      return reply.status(200).send(result);
    },
  );
}
