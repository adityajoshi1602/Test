import { eq, asc, desc, and, inArray, sql } from 'drizzle-orm';
import { db } from '../../common/db/index.js';
import {
  tests,
  sections,
  questions,
  questionOptions,
  testAttempts,
  attemptResponses,
  attemptEventLogs,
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

export async function getStudentDashboard(studentId: string) {
  const [publishedTests, attempts] = await Promise.all([
    db
      .select()
      .from(tests)
      .where(eq(tests.isPublished, true))
      .orderBy(desc(tests.startWindow)),
    db
      .select({
        attempt: testAttempts,
        testTitle: tests.title,
        resultsPublished: tests.resultsPublished,
        durationSeconds: tests.durationSeconds,
      })
      .from(testAttempts)
      .innerJoin(tests, eq(testAttempts.testId, tests.id))
      .where(eq(testAttempts.studentId, studentId))
      .orderBy(desc(testAttempts.startedAt)),
  ]);

  const attemptByTestId = new Map(attempts.map((row) => [row.attempt.testId, row.attempt]));
  const now = new Date();

  const gradedVisibleAttempts = attempts.filter(
    (row) => row.attempt.status === 'GRADED' && row.resultsPublished,
  );

  const totalAttempts = attempts.length;
  const averageScore =
    gradedVisibleAttempts.length > 0
      ? Number(
          (
            gradedVisibleAttempts.reduce(
              (acc, r) => acc + (r.attempt.totalScore ? Number(r.attempt.totalScore) : 0),
              0,
            ) / gradedVisibleAttempts.length
          ).toFixed(2),
        )
      : 0;

  const averageAccuracyPercentage =
    gradedVisibleAttempts.length > 0
      ? Number(
          (
            gradedVisibleAttempts.reduce(
              (acc, r) =>
                acc + (r.attempt.accuracyPercentage ? Number(r.attempt.accuracyPercentage) : 0),
              0,
            ) / gradedVisibleAttempts.length
          ).toFixed(2),
        )
      : 0;

  const percentiles = gradedVisibleAttempts
    .map((r) => (r.attempt.percentile !== null ? Number(r.attempt.percentile) : null))
    .filter((p): p is number => p !== null);

  const bestPercentile = percentiles.length > 0 ? Math.max(...percentiles) : null;

  const attemptHistory = attempts.map(({ attempt, testTitle, resultsPublished }) => {
    const canViewScore = attempt.status === 'GRADED' && resultsPublished;
    return {
      attemptId: attempt.id,
      testId: attempt.testId,
      testTitle,
      status: attempt.status,
      startedAt: attempt.startedAt.toISOString(),
      submittedAt: attempt.submittedAt?.toISOString() ?? null,
      resultsPublished,
      totalScore: canViewScore && attempt.totalScore !== null ? Number(attempt.totalScore) : null,
      maxScore: canViewScore && attempt.maxScore !== null ? Number(attempt.maxScore) : null,
      accuracyPercentage:
        canViewScore && attempt.accuracyPercentage !== null
          ? Number(attempt.accuracyPercentage)
          : null,
      rank: canViewScore ? attempt.rank : null,
      percentile: canViewScore && attempt.percentile !== null ? Number(attempt.percentile) : null,
    };
  });

  const availableTests = publishedTests.map((t) => {
    const existing = attemptByTestId.get(t.id);
    const windowState =
      now < t.startWindow ? 'UPCOMING' : now <= t.endWindow ? 'ACTIVE' : 'ENDED';

    return {
      id: t.id,
      title: t.title,
      description: t.description,
      durationSeconds: t.durationSeconds,
      startWindow: t.startWindow.toISOString(),
      endWindow: t.endWindow.toISOString(),
      resultsPublished: t.resultsPublished,
      windowState,
      attemptStatus: existing ? existing.status : 'NOT_STARTED',
      attemptId: existing ? existing.id : null,
    };
  });

  return {
    metrics: {
      totalAttempts,
      gradedAttempts: gradedVisibleAttempts.length,
      averageScore,
      averageAccuracyPercentage,
      bestPercentile,
    },
    attemptHistory,
    tests: availableTests,
  };
}

export async function getStudentAttemptAnalysis(attemptId: string, studentId: string) {
  const [attempt] = await db
    .select()
    .from(testAttempts)
    .where(eq(testAttempts.id, attemptId))
    .limit(1);

  if (!attempt) {
    throw Errors.notFound('ATTEMPT_NOT_FOUND', `Attempt ${attemptId} not found`);
  }

  if (attempt.studentId !== studentId) {
    throw Errors.forbidden('ATTEMPT_OWNERSHIP_DENIED', 'You do not own this attempt');
  }

  if (attempt.status !== 'GRADED') {
    throw Errors.conflict(
      'ATTEMPT_NOT_GRADED',
      `Attempt analysis is not available yet (status: ${attempt.status})`,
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

  const [responses, eventLogs, questionAvgRows] = await Promise.all([
    db.select().from(attemptResponses).where(eq(attemptResponses.attemptId, attemptId)),
    db
      .select()
      .from(attemptEventLogs)
      .where(eq(attemptEventLogs.attemptId, attemptId))
      .orderBy(asc(attemptEventLogs.createdAt), asc(attemptEventLogs.id)),
    db
      .select({
        questionId: attemptResponses.questionId,
        avgTimeSeconds: sql<number>`COALESCE(ROUND(AVG(${attemptResponses.timeSpentSeconds})::numeric, 1), 0)`,
      })
      .from(attemptResponses)
      .innerJoin(testAttempts, eq(attemptResponses.attemptId, testAttempts.id))
      .where(and(eq(testAttempts.testId, attempt.testId), eq(testAttempts.status, 'GRADED')))
      .groupBy(attemptResponses.questionId),
  ]);

  const responseByQuestionId = new Map(responses.map((r) => [r.questionId, r]));
  const avgTimeByQuestionId = new Map(
    questionAvgRows.map((row) => [row.questionId, Number(row.avgTimeSeconds)]),
  );

  const eventsByQuestionId = new Map<
    string,
    Array<{
      id: number;
      eventType: string;
      previousValue: unknown;
      newValue: unknown;
      createdAt: string;
    }>
  >();

  for (const ev of eventLogs) {
    const list = eventsByQuestionId.get(ev.questionId) ?? [];
    list.push({
      id: ev.id,
      eventType: ev.eventType,
      previousValue: ev.previousValue,
      newValue: ev.newValue,
      createdAt: ev.createdAt.toISOString(),
    });
    eventsByQuestionId.set(ev.questionId, list);
  }

  const sectionSummary = test.sections.map((sec) => {
    let score = 0;
    let maxScore = 0;
    let correctCount = 0;
    let incorrectCount = 0;
    let unattemptedCount = 0;
    let timeSpentSeconds = 0;

    for (const q of sec.questions) {
      maxScore += q.markingScheme.positive;
      const resp = responseByQuestionId.get(q.id);
      if (!resp || resp.selectedAnswer === null) {
        unattemptedCount += 1;
      } else if (resp.isCorrect === true) {
        correctCount += 1;
      } else {
        incorrectCount += 1;
      }
      score += resp?.marksAwarded ? Number(resp.marksAwarded) : 0;
      timeSpentSeconds += resp?.timeSpentSeconds ?? 0;
    }

    const attemptedCount = correctCount + incorrectCount;
    const accuracyPercentage =
      attemptedCount > 0 ? Number(((correctCount / attemptedCount) * 100).toFixed(2)) : 0;

    return {
      sectionId: sec.id,
      title: sec.title,
      orderIndex: sec.orderIndex,
      score: Number(score.toFixed(2)),
      maxScore: Number(maxScore.toFixed(2)),
      correctCount,
      incorrectCount,
      unattemptedCount,
      accuracyPercentage,
      timeSpentSeconds,
    };
  });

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
        averagePeerTimeSeconds: avgTimeByQuestionId.get(q.id) ?? 0,
        changeCount: resp?.changeCount ?? 0,
        eventHistory: eventsByQuestionId.get(q.id) ?? [],
      };
    }),
  );

  return {
    attempt: {
      id: attempt.id,
      testId: attempt.testId,
      testTitle: test.title,
      status: attempt.status,
      startedAt: attempt.startedAt.toISOString(),
      submittedAt: attempt.submittedAt?.toISOString() ?? null,
      totalScore: attempt.totalScore ? Number(attempt.totalScore) : 0,
      maxScore: attempt.maxScore ? Number(attempt.maxScore) : 0,
      accuracyPercentage: attempt.accuracyPercentage ? Number(attempt.accuracyPercentage) : 0,
      rank: attempt.rank,
      percentile: attempt.percentile ? Number(attempt.percentile) : null,
    },
    sections: sectionSummary,
    questions: questionBreakdown,
  };
}