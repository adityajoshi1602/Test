import { eq, asc } from 'drizzle-orm';
import { db } from '../../common/db/index.js';
import {
  tests,
  sections,
  questions,
  questionOptions,
  testAttempts,
} from '../../common/db/schema.js';
import { redis } from '../../common/redis/index.js';
import { Errors } from '../../common/errors/index.js';
import type { CorrectAnswer, MarkingScheme, QuestionType } from '../../common/schemas/index.js';
import {
  sanitizeTestPaper,
  type SanitizedOption,
  type SanitizedQuestion,
  type SanitizedSection,
  type SanitizedTestPaper,
} from './sanitizer.js';
import crypto from 'node:crypto';
import { desc } from 'drizzle-orm';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../../common/config/env.js';

export {
  sanitizeTestPaper,
  type SanitizedOption,
  type SanitizedQuestion,
  type SanitizedSection,
  type SanitizedTestPaper,
};

const PAPER_CACHE_TTL_SECONDS = 3600;

export interface GradingQuestion {
  id: string;
  sectionId: string;
  questionType: QuestionType;
  contentText: string;
  explanationText: string | null;
  orderIndex: number;
  markingScheme: MarkingScheme;
  correctAnswer: CorrectAnswer;
  optionIds: string[];
}

export interface GradingTestPaper {
  testId: string;
  resultsPublished: boolean;
  questionsById: Record<string, GradingQuestion>;
  sectionTimeLimitsByQuestionId: Record<string, number | null>;
}

const studentPaperKey = (testId: string) => `paper:student:${testId}`;
const gradingPaperKey = (testId: string) => `paper:grading:${testId}`;

async function loadFullTestFromDb(testId: string) {
  const test = await db.query.tests.findFirst({
    where: eq(tests.id, testId),
    with: {
      sections: {
        orderBy: [asc(sections.orderIndex)],
        with: {
          questions: {
            orderBy: [asc(questions.orderIndex)],
            with: {
              options: {
                orderBy: [asc(questionOptions.orderIndex)],
              },
            },
          },
        },
      },
    },
  });

  if (!test) {
    throw Errors.notFound('TEST_NOT_FOUND', `Test ${testId} not found`);
  }

  return test;
}

export async function getStudentPaper(testId: string): Promise<SanitizedTestPaper> {
  const cached = await redis.get(studentPaperKey(testId));
  if (cached) {
    return JSON.parse(cached) as SanitizedTestPaper;
  }

  const fullTest = await loadFullTestFromDb(testId);
  const sanitized = sanitizeTestPaper(fullTest);

  await redis.set(studentPaperKey(testId), JSON.stringify(sanitized), 'EX', PAPER_CACHE_TTL_SECONDS);
  return sanitized;
}

export async function getGradingKey(testId: string): Promise<GradingTestPaper> {
  const cached = await redis.get(gradingPaperKey(testId));
  if (cached) {
    return JSON.parse(cached) as GradingTestPaper;
  }

  const fullTest = await loadFullTestFromDb(testId);
  const questionsById: Record<string, GradingQuestion> = {};
  const sectionTimeLimitsByQuestionId: Record<string, number | null> = {};

  for (const sec of fullTest.sections) {
    for (const q of sec.questions) {
      questionsById[q.id] = {
        id: q.id,
        sectionId: q.sectionId,
        questionType: q.questionType,
        contentText: q.contentText,
        explanationText: q.explanationText,
        orderIndex: q.orderIndex,
        markingScheme: q.markingScheme,
        correctAnswer: q.correctAnswer,
        optionIds: q.options.map((o) => o.id),
      };
      sectionTimeLimitsByQuestionId[q.id] = sec.sectionTimeLimitSeconds;
    }
  }

  const gradingPaper: GradingTestPaper = {
    testId: fullTest.id,
    resultsPublished: fullTest.resultsPublished,
    questionsById,
    sectionTimeLimitsByQuestionId,
  };

  await redis.set(
    gradingPaperKey(testId),
    JSON.stringify(gradingPaper),
    'EX',
    PAPER_CACHE_TTL_SECONDS,
  );
  return gradingPaper;
}

export async function invalidateTestCache(testId: string): Promise<void> {
  await redis.del(studentPaperKey(testId), gradingPaperKey(testId));
}

/**
 * Edit Lock: Test structure, questions, options, and marking schemes cannot be edited
 * once at least one attempt exists for that test.
 */
export async function assertTestEditable(testId: string): Promise<void> {
  const existingAttempt = await db
    .select({ id: testAttempts.id })
    .from(testAttempts)
    .where(eq(testAttempts.testId, testId))
    .limit(1);

  if (existingAttempt.length > 0) {
    throw Errors.conflict(
      'TEST_EDIT_LOCKED',
      'Test structure, questions, options, and marking schemes cannot be edited once an attempt exists.',
    );
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

export async function createAdminTest(
  adminId: string,
  input: {
    title: string;
    description?: string | null;
    durationSeconds: number;
    startWindow: Date;
    endWindow: Date;
    isPublished?: boolean;
  },
) {
  if (input.endWindow <= input.startWindow) {
    throw Errors.badRequest('INVALID_TIME_WINDOW', 'endWindow must be strictly after startWindow');
  }

  const [created] = await db
    .insert(tests)
    .values({
      title: input.title.trim(),
      description: input.description ?? null,
      durationSeconds: input.durationSeconds,
      startWindow: input.startWindow,
      endWindow: input.endWindow,
      isPublished: input.isPublished ?? false,
      createdBy: adminId,
    })
    .returning();

  if (!created) {
    throw Errors.internal('Failed to create test');
  }

  return created;
}

export async function listAdminTests() {
  return db.select().from(tests).orderBy(desc(tests.createdAt));
}

export async function updateAdminTest(
  testId: string,
  input: {
    title?: string;
    description?: string | null;
    durationSeconds?: number;
    startWindow?: Date;
    endWindow?: Date;
    isPublished?: boolean;
    resultsPublished?: boolean;
  },
) {
  const [existing] = await db.select().from(tests).where(eq(tests.id, testId)).limit(1);
  if (!existing) {
    throw Errors.notFound('TEST_NOT_FOUND', `Test ${testId} not found`);
  }

  const structuralChange =
    input.title !== undefined ||
    input.description !== undefined ||
    input.durationSeconds !== undefined ||
    input.startWindow !== undefined ||
    input.endWindow !== undefined;

  if (structuralChange) {
    await assertTestEditable(testId);
  }

  const nextStart = input.startWindow ?? existing.startWindow;
  const nextEnd = input.endWindow ?? existing.endWindow;
  if (nextEnd <= nextStart) {
    throw Errors.badRequest('INVALID_TIME_WINDOW', 'endWindow must be strictly after startWindow');
  }

  const [updated] = await db
    .update(tests)
    .set({
      ...(input.title !== undefined ? { title: input.title.trim() } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.durationSeconds !== undefined ? { durationSeconds: input.durationSeconds } : {}),
      ...(input.startWindow !== undefined ? { startWindow: input.startWindow } : {}),
      ...(input.endWindow !== undefined ? { endWindow: input.endWindow } : {}),
      ...(input.isPublished !== undefined ? { isPublished: input.isPublished } : {}),
      ...(input.resultsPublished !== undefined
        ? { resultsPublished: input.resultsPublished }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(tests.id, testId))
    .returning();

  if (!updated) {
    throw Errors.internal('Failed to update test');
  }

  await invalidateTestCache(testId);
  return updated;
}

export async function createAdminSection(
  testId: string,
  input: {
    title: string;
    orderIndex: number;
    sectionTimeLimitSeconds?: number | null;
  },
) {
  const [test] = await db.select({ id: tests.id }).from(tests).where(eq(tests.id, testId)).limit(1);
  if (!test) {
    throw Errors.notFound('TEST_NOT_FOUND', `Test ${testId} not found`);
  }

  await assertTestEditable(testId);

  try {
    const [created] = await db
      .insert(sections)
      .values({
        testId,
        title: input.title.trim(),
        orderIndex: input.orderIndex,
        sectionTimeLimitSeconds: input.sectionTimeLimitSeconds ?? null,
      })
      .returning();

    if (!created) {
      throw Errors.internal('Failed to create section');
    }

    await invalidateTestCache(testId);
    return created;
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw Errors.conflict(
        'DUPLICATE_SECTION_ORDER',
        `A section with orderIndex ${input.orderIndex} already exists in this test`,
      );
    }
    throw err;
  }
}

export interface QuestionOptionInput {
  optionText?: string | null;
  imageUrl?: string | null;
  isCorrect: boolean;
  orderIndex: number;
}

export async function createAdminQuestion(
  sectionId: string,
  input: {
    questionType: QuestionType;
    contentText: string;
    imageUrl?: string | null;
    explanationText?: string | null;
    orderIndex: number;
    markingScheme: MarkingScheme;
    correctAnswer?: CorrectAnswer;
    options?: QuestionOptionInput[];
  },
) {
  const [section] = await db
    .select({ id: sections.id, testId: sections.testId })
    .from(sections)
    .where(eq(sections.id, sectionId))
    .limit(1);

  if (!section) {
    throw Errors.notFound('SECTION_NOT_FOUND', `Section ${sectionId} not found`);
  }

  await assertTestEditable(section.testId);

  const isChoiceType =
    input.questionType === 'SINGLE_CHOICE' || input.questionType === 'MULTIPLE_CHOICE';

  if (isChoiceType) {
    if (!input.options || input.options.length < 2) {
      throw Errors.badRequest(
        'INVALID_OPTIONS',
        'Choice questions require at least 2 options',
      );
    }
    const correctCount = input.options.filter((o) => o.isCorrect).length;
    if (input.questionType === 'SINGLE_CHOICE' && correctCount !== 1) {
      throw Errors.badRequest(
        'INVALID_SINGLE_CHOICE',
        'SINGLE_CHOICE questions must have exactly 1 option marked isCorrect: true',
      );
    }
    if (input.questionType === 'MULTIPLE_CHOICE' && correctCount < 1) {
      throw Errors.badRequest(
        'INVALID_MULTIPLE_CHOICE',
        'MULTIPLE_CHOICE questions must have at least 1 option marked isCorrect: true',
      );
    }
  } else if (!input.correctAnswer) {
    throw Errors.badRequest(
      'MISSING_CORRECT_ANSWER',
      `${input.questionType} questions require a correctAnswer payload`,
    );
  }

  try {
    const result = await db.transaction(async (tx) => {
      const placeholderAnswer: CorrectAnswer = input.correctAnswer ?? { value: 0 };

      const [createdQuestion] = await tx
        .insert(questions)
        .values({
          sectionId,
          questionType: input.questionType,
          contentText: input.contentText,
          imageUrl: input.imageUrl ?? null,
          explanationText: input.explanationText ?? null,
          orderIndex: input.orderIndex,
          markingScheme: input.markingScheme,
          correctAnswer: placeholderAnswer,
        })
        .returning();

      if (!createdQuestion) {
        throw Errors.internal('Failed to create question');
      }

      if (!isChoiceType) {
        return {
          ...createdQuestion,
          options: [],
        };
      }

      const insertedOptions = await tx
        .insert(questionOptions)
        .values(
          input.options!.map((opt) => ({
            questionId: createdQuestion.id,
            optionText: opt.optionText ?? null,
            imageUrl: opt.imageUrl ?? null,
            isCorrect: opt.isCorrect,
            orderIndex: opt.orderIndex,
          })),
        )
        .returning();

      const derivedCorrectAnswer: CorrectAnswer = {
        optionIds: insertedOptions.filter((o) => o.isCorrect).map((o) => o.id),
      };

      const [updatedQuestion] = await tx
        .update(questions)
        .set({ correctAnswer: derivedCorrectAnswer })
        .where(eq(questions.id, createdQuestion.id))
        .returning();

      if (!updatedQuestion) {
        throw Errors.internal('Failed to finalize question answer key');
      }

      return {
        ...updatedQuestion,
        options: insertedOptions,
      };
    });

    await invalidateTestCache(section.testId);
    return result;
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw Errors.conflict(
        'DUPLICATE_QUESTION_ORDER',
        'Duplicate orderIndex detected for question or option',
      );
    }
    throw err;
  }
}

export async function updateAdminQuestion(
  questionId: string,
  input: {
    contentText?: string;
    imageUrl?: string | null;
    explanationText?: string | null;
    orderIndex?: number;
    markingScheme?: MarkingScheme;
    correctAnswer?: CorrectAnswer;
    options?: QuestionOptionInput[];
  },
) {
  const [existing] = await db
    .select({
      question: questions,
      testId: sections.testId,
    })
    .from(questions)
    .innerJoin(sections, eq(questions.sectionId, sections.id))
    .where(eq(questions.id, questionId))
    .limit(1);

  if (!existing) {
    throw Errors.notFound('QUESTION_NOT_FOUND', `Question ${questionId} not found`);
  }

  await assertTestEditable(existing.testId);

  const isChoiceType =
    existing.question.questionType === 'SINGLE_CHOICE' ||
    existing.question.questionType === 'MULTIPLE_CHOICE';

  if (input.options) {
    if (!isChoiceType) {
      throw Errors.badRequest(
        'OPTIONS_NOT_ALLOWED',
        `Cannot attach options to ${existing.question.questionType} question`,
      );
    }
    const correctCount = input.options.filter((o) => o.isCorrect).length;
    if (existing.question.questionType === 'SINGLE_CHOICE' && correctCount !== 1) {
      throw Errors.badRequest(
        'INVALID_SINGLE_CHOICE',
        'SINGLE_CHOICE questions must have exactly 1 option marked isCorrect: true',
      );
    }
    if (existing.question.questionType === 'MULTIPLE_CHOICE' && correctCount < 1) {
      throw Errors.badRequest(
        'INVALID_MULTIPLE_CHOICE',
        'MULTIPLE_CHOICE questions must have at least 1 option marked isCorrect: true',
      );
    }
  }

  try {
    const updated = await db.transaction(async (tx) => {
      let nextCorrectAnswer = input.correctAnswer;
      let nextOptions = await tx
        .select()
        .from(questionOptions)
        .where(eq(questionOptions.questionId, questionId))
        .orderBy(asc(questionOptions.orderIndex));

      if (input.options) {
        await tx.delete(questionOptions).where(eq(questionOptions.questionId, questionId));
        nextOptions = await tx
          .insert(questionOptions)
          .values(
            input.options.map((opt) => ({
              questionId,
              optionText: opt.optionText ?? null,
              imageUrl: opt.imageUrl ?? null,
              isCorrect: opt.isCorrect,
              orderIndex: opt.orderIndex,
            })),
          )
          .returning();

        nextCorrectAnswer = {
          optionIds: nextOptions.filter((o) => o.isCorrect).map((o) => o.id),
        };
      }

      const [row] = await tx
        .update(questions)
        .set({
          ...(input.contentText !== undefined ? { contentText: input.contentText } : {}),
          ...(input.imageUrl !== undefined ? { imageUrl: input.imageUrl } : {}),
          ...(input.explanationText !== undefined
            ? { explanationText: input.explanationText }
            : {}),
          ...(input.orderIndex !== undefined ? { orderIndex: input.orderIndex } : {}),
          ...(input.markingScheme !== undefined ? { markingScheme: input.markingScheme } : {}),
          ...(nextCorrectAnswer !== undefined ? { correctAnswer: nextCorrectAnswer } : {}),
        })
        .where(eq(questions.id, questionId))
        .returning();

      if (!row) {
        throw Errors.internal('Failed to update question');
      }

      return {
        ...row,
        options: nextOptions,
      };
    });

    await invalidateTestCache(existing.testId);
    return updated;
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw Errors.conflict(
        'DUPLICATE_QUESTION_ORDER',
        'Duplicate orderIndex detected for question or option',
      );
    }
    throw err;
  }
}

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

export async function generatePresignedMediaUpload(input: {
  fileName: string;
  contentType: 'image/png' | 'image/jpeg' | 'image/webp';
  fileSizeBytes: number;
}) {
  if (!env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) {
    throw Errors.unprocessable(
      'STORAGE_NOT_CONFIGURED',
      'Object storage environment variables (S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY) are not configured',
    );
  }

  const ext = MIME_EXTENSIONS[input.contentType] ?? 'bin';
  const objectKey = `questions/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.${ext}`;

  const s3Client = new S3Client({
    region: env.S3_REGION,
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  });

  const command = new PutObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: objectKey,
    ContentType: input.contentType,
    ContentLength: input.fileSizeBytes,
  });

  const uploadUrl = await getSignedUrl(s3Client, command, { expiresIn: 300 });
  const baseCdn = env.S3_PUBLIC_CDN_URL
    ? env.S3_PUBLIC_CDN_URL.replace(/\/$/, '')
    : env.S3_ENDPOINT
      ? `${env.S3_ENDPOINT.replace(/\/$/, '')}/${env.S3_BUCKET}`
      : `https://${env.S3_BUCKET}.s3.${env.S3_REGION}.amazonaws.com`;

  return {
    uploadUrl,
    publicCdnUrl: `${baseCdn}/${objectKey}`,
    objectKey,
    expiresInSeconds: 300,
  };
}
