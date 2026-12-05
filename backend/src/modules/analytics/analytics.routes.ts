import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, authorize } from '../auth/auth.guard.js';
import { getAttemptResults } from './analytics.service.js';

const attemptIdParamSchema = z.object({
  attemptId: z.string().uuid(),
});

export async function analyticsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/attempts/:attemptId/results',
    {
      preHandler: [authenticate, authorize('STUDENT', 'ADMIN')],
    },
    async (request, reply) => {
      const { attemptId } = attemptIdParamSchema.parse(request.params);
      const results = await getAttemptResults(attemptId, request.user!);
      return reply.status(200).send(results);
    },
  );
}
