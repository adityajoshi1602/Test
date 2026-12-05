import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, authorize } from '../auth/auth.guard.js';
import {
  getAttemptResults,
  getStudentDashboard,
  getStudentAttemptAnalysis,
} from './analytics.service.js';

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

  app.get(
    '/tests',
    {
      preHandler: [authenticate, authorize('STUDENT')],
    },
    async (request, reply) => {
      const dashboard = await getStudentDashboard(request.user!.id);
      return reply.status(200).send({ tests: dashboard.tests });
    },
  );

  app.get(
    '/student/dashboard',
    {
      preHandler: [authenticate, authorize('STUDENT')],
    },
    async (request, reply) => {
      const dashboard = await getStudentDashboard(request.user!.id);
      return reply.status(200).send(dashboard);
    },
  );

  app.get(
    '/student/attempts/:attemptId/analysis',
    {
      preHandler: [authenticate, authorize('STUDENT')],
    },
    async (request, reply) => {
      const { attemptId } = attemptIdParamSchema.parse(request.params);
      const analysis = await getStudentAttemptAnalysis(attemptId, request.user!.id);
      return reply.status(200).send(analysis);
    },
  );
}