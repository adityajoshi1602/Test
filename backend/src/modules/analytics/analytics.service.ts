import { eq, asc } from 'drizzle-orm';
import { db } from '../../common/db/index.js';
import {
  tests,
  sections,
  questions,
  questionOptions,
  testAttempts,
  attemptResponses,
} from '../../common/db/schema.js';
import { Errors } from '../../common/errors/index.js';
import type { AuthUser } from '../auth/auth.guard.js';

export async function getAttemptResults(attemptId: string, user: AuthUser) {
  const [attempt] = await db
    .select()
    .from(testAttempts)
    .where(eq(testAttempts.id, attemptId))
    .limit(1);

  if (!attempt) {
    throw Errors.notFound('ATTEMPT_NOT_FOUND', `Attempt ${attemptId} not found`);
  }

  if (user.role !== 'ADMIN' && attempt.studentId !== user.id) {
    throw Errors.forbidden('ATTEMPT_OWNERSHIP_DENIED', 'You do not own this attempt');
  }

  if (attempt.status !== 'GRADED') {
    throw Errors.conflict(
      'ATTEMPT_NOT_GRADED',
      `Attempt results are not ready yet (status: ${attempt.status})`,
    );
  }

  const test = await db.query.tests.findFirst({
    where: eq(tests.id, attempt.testId),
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
    throw Errors.notFound('TEST_NOT_FOUND', `Test ${attempt.testId} not found`);
  }

  if (!test.resultsPublished) {
    throw Errors.forbidden(
      'RESULTS_NOT_PUBLISHED',
      'Results and answer keys have not been published for this test yet',
    );
  }

  const responses = await db
    .select()
    .from(attemptResponses)
    .where(eq(attemptResponses.attemptId, attemptId));

  const responseByQuestionId = new Map(responses.map((r) => [r.questionId, r]));

  const questionBreakdown = test.sections.flatMap((sec) =>
    sec.questions.map((q) => {
      const resp = responseByQuestionId.get(q.id);
      return {
        questionId: q.id,
        sectionId: sec.id,
        sectionTitle: sec.title,
        questionType: q.questionType,
        orderIndex: q.orderIndex,
        contentText: q.contentText,
        imageUrl: q.imageUrl,
        options: q.options.map((o) => ({
          id: o.id,
          optionText: o.optionText,
          imageUrl: o.imageUrl,
          isCorrect: o.isCorrect,
          orderIndex: o.orderIndex,
        })),
        markingScheme: q.markingScheme,
        correctAnswer: q.correctAnswer,
        explanationText: q.explanationText,
        selectedAnswer: resp?.selectedAnswer ?? null,
        status: resp?.status ?? 'NOT_VISITED',
        marksAwarded: resp?.marksAwarded ? Number(resp.marksAwarded) : 0,
        isCorrect: resp?.isCorrect ?? null,
        timeSpentSeconds: resp?.timeSpentSeconds ?? 0,
        changeCount: resp?.changeCount ?? 0,
      };
    }),
  );

  return {
    attempt: {
      id: attempt.id,
      testId: attempt.testId,
      testTitle: test.title,
      studentId: attempt.studentId,
      status: attempt.status,
      startedAt: attempt.startedAt.toISOString(),
      submittedAt: attempt.submittedAt?.toISOString() ?? null,
      totalScore: attempt.totalScore ? Number(attempt.totalScore) : 0,
      maxScore: attempt.maxScore ? Number(attempt.maxScore) : 0,
      accuracyPercentage: attempt.accuracyPercentage ? Number(attempt.accuracyPercentage) : 0,
      rank: attempt.rank,
      percentile: attempt.percentile ? Number(attempt.percentile) : null,
    },
    questions: questionBreakdown,
  };
}
