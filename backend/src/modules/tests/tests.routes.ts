import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, authorize } from '../auth/auth.guard.js';
import {
  questionTypeSchema,
  markingSchemeSchema,
  correctAnswerSchema,
} from '../../common/schemas/index.js';
import {
  createAdminTest,
  listAdminTests,
  updateAdminTest,
  createAdminSection,
  createAdminQuestion,
  updateAdminQuestion,
  generatePresignedMediaUpload,
} from './tests.service.js';

const testIdParamSchema = z.object({
  testId: z.string().uuid(),
});

const sectionIdParamSchema = z.object({
  sectionId: z.string().uuid(),
});

const questionIdParamSchema = z.object({
  questionId: z.string().uuid(),
});

const createTestBodySchema = z.object({
  title: z.string().min(1).max(255),
  description: z.string().nullable().optional(),
  durationSeconds: z.number().int().positive(),
  startWindow: z.coerce.date(),
  endWindow: z.coerce.date(),
  isPublished: z.boolean().optional().default(false),
});

const updateTestBodySchema = z.object({
  title: z.string().min(1).max(255).optional(),
  description: z.string().nullable().optional(),
  durationSeconds: z.number().int().positive().optional(),
  startWindow: z.coerce.date().optional(),
  endWindow: z.coerce.date().optional(),
  isPublished: z.boolean().optional(),
  resultsPublished: z.boolean().optional(),
});

const createSectionBodySchema = z.object({
  title: z.string().min(1).max(150),
  orderIndex: z.number().int().nonnegative(),
  sectionTimeLimitSeconds: z.number().int().positive().nullable().optional(),
});

const optionInputSchema = z.object({
  optionText: z.string().nullable().optional(),
  imageUrl: z.string().url().nullable().optional(),
  isCorrect: z.boolean(),
  orderIndex: z.number().int().nonnegative(),
});

const createQuestionBodySchema = z.object({
  questionType: questionTypeSchema,
  contentText: z.string().min(1),
  imageUrl: z.string().url().nullable().optional(),
  explanationText: z.string().nullable().optional(),
  orderIndex: z.number().int().nonnegative(),
  markingScheme: markingSchemeSchema,
  correctAnswer: correctAnswerSchema.optional(),
  options: z.array(optionInputSchema).optional(),
});

const updateQuestionBodySchema = z.object({
  contentText: z.string().min(1).optional(),
  imageUrl: z.string().url().nullable().optional(),
  explanationText: z.string().nullable().optional(),
  orderIndex: z.number().int().nonnegative().optional(),
  markingScheme: markingSchemeSchema.optional(),
  correctAnswer: correctAnswerSchema.optional(),
  options: z.array(optionInputSchema).optional(),
});

const presignedMediaBodySchema = z.object({
  fileName: z.string().min(1).max(255),
  contentType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  fileSizeBytes: z.number().int().positive().max(5 * 1024 * 1024),
});

export async function testsRoutes(app: FastifyInstance): Promise<void> {
  const adminGuard = [authenticate, authorize('ADMIN')];

  app.post(
    '/admin/tests',
    { preHandler: adminGuard },
    async (request, reply) => {
      const body = createTestBodySchema.parse(request.body);
      const created = await createAdminTest(request.user!.id, body);
      return reply.status(201).send({ test: created });
    },
  );

  app.get(
    '/admin/tests',
    { preHandler: adminGuard },
    async (_request, reply) => {
      const allTests = await listAdminTests();
      return reply.status(200).send({ tests: allTests });
    },
  );

  app.patch(
    '/admin/tests/:testId',
    { preHandler: adminGuard },
    async (request, reply) => {
      const { testId } = testIdParamSchema.parse(request.params);
      const body = updateTestBodySchema.parse(request.body);
      const updated = await updateAdminTest(testId, body);
      return reply.status(200).send({ test: updated });
    },
  );

  app.post(
    '/admin/tests/:testId/sections',
    { preHandler: adminGuard },
    async (request, reply) => {
      const { testId } = testIdParamSchema.parse(request.params);
      const body = createSectionBodySchema.parse(request.body);
      const created = await createAdminSection(testId, body);
      return reply.status(201).send({ section: created });
    },
  );

  app.post(
    '/admin/sections/:sectionId/questions',
    { preHandler: adminGuard },
    async (request, reply) => {
      const { sectionId } = sectionIdParamSchema.parse(request.params);
      const body = createQuestionBodySchema.parse(request.body);
      const created = await createAdminQuestion(sectionId, body);
      return reply.status(201).send({ question: created });
    },
  );

  app.patch(
    '/admin/questions/:questionId',
    { preHandler: adminGuard },
    async (request, reply) => {
      const { questionId } = questionIdParamSchema.parse(request.params);
      const body = updateQuestionBodySchema.parse(request.body);
      const updated = await updateAdminQuestion(questionId, body);
      return reply.status(200).send({ question: updated });
    },
  );

  app.post(
    '/admin/media/presigned-url',
    {
      preHandler: adminGuard,
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
        },
      },
    },
    async (request, reply) => {
      const body = presignedMediaBodySchema.parse(request.body);
      const presigned = await generatePresignedMediaUpload(body);
      return reply.status(200).send(presigned);
    },
  );
}