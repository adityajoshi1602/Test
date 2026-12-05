import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, authorize } from '../auth/auth.guard.js';
import {
  getAttemptResults,
  getStudentDashboard,
  getStudentAttemptAnalysis,
  getAdminLiveTestMonitor,
  getAdminAttemptAudit,
  getAdminTestOverview,
  getAdminTestQuestionStats,
} from './analytics.service.js';

const attemptIdParamSchema = z.object({
  attemptId: z.string().uuid(),
});

const testIdParamSchema = z.object({
  testId: z.string().uuid(),
});

const liveQuerySchema = z.object({
  status: z.enum(['IN_PROGRESS', 'SUBMITTED', 'AUTO_SUBMITTED', 'GRADED']).optional(),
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

  app.get(
    '/admin/tests/:testId/live',
    {
      preHandler: [authenticate, authorize('ADMIN')],
    },
    async (request, reply) => {
      const { testId } = testIdParamSchema.parse(request.params);
      const { status } = liveQuerySchema.parse(request.query);
      const live = await getAdminLiveTestMonitor(testId, status);
      return reply.status(200).send(live);
    },
  );

  app.get(
    '/admin/attempts/:attemptId/audit',
    {
      preHandler: [authenticate, authorize('ADMIN')],
    },
    async (request, reply) => {
      const { attemptId } = attemptIdParamSchema.parse(request.params);
      const audit = await getAdminAttemptAudit(attemptId);
      return reply.status(200).send(audit);
    },
  );

  app.get(
    '/admin/tests/:testId/overview',
    {
      preHandler: [authenticate, authorize('ADMIN')],
    },
    async (request, reply) => {
      const { testId } = testIdParamSchema.parse(request.params);
      const overview = await getAdminTestOverview(testId);
      return reply.status(200).send(overview);
    },
  );

  app.get(
    '/admin/tests/:testId/question-stats',
    {
      preHandler: [authenticate, authorize('ADMIN')],
    },
    async (request, reply) => {
      const { testId } = testIdParamSchema.parse(request.params);
      const stats = await getAdminTestQuestionStats(testId);
      return reply.status(200).send(stats);
    },
  );
}