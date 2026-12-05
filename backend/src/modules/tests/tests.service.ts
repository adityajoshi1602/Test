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
