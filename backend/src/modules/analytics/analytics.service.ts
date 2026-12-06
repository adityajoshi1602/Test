import { eq, asc, desc, and, inArray, sql } from 'drizzle-orm';
import { db } from '../../common/db/index.js';
import {
  users,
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

export type AttemptStatusFilter = 'IN_PROGRESS' | 'SUBMITTED' | 'AUTO_SUBMITTED' | 'GRADED';

export async function getAdminLiveTestMonitor(
  testId: string,
  statusFilter?: AttemptStatusFilter,
) {
  const [test] = await db
    .select({
      id: tests.id,
      title: tests.title,
      durationSeconds: tests.durationSeconds,
      startWindow: tests.startWindow,
      endWindow: tests.endWindow,
      isPublished: tests.isPublished,
    })
    .from(tests)
    .where(eq(tests.id, testId))
    .limit(1);

  if (!test) {
    throw Errors.notFound('TEST_NOT_FOUND', `Test ${testId} not found`);
  }

  const [questionCountRow] = await db
    .select({
      totalQuestions: sql<number>`COUNT(${questions.id})::int`,
    })
    .from(questions)
    .innerJoin(sections, eq(questions.sectionId, sections.id))
    .where(eq(sections.testId, testId));

  const totalQuestionsCount = questionCountRow?.totalQuestions ?? 0;

  const attemptRows = await db
    .select({
      attempt: testAttempts,
      studentName: users.fullName,
      studentEmail: users.email,
      answeredCount: sql<number>`COALESCE(SUM(CASE WHEN ${attemptResponses.selectedAnswer} IS NOT NULL THEN 1 ELSE 0 END), 0)::int`,
    })
    .from(testAttempts)
    .innerJoin(users, eq(testAttempts.studentId, users.id))
    .leftJoin(attemptResponses, eq(attemptResponses.attemptId, testAttempts.id))
    .where(eq(testAttempts.testId, testId))
    .groupBy(testAttempts.id, users.id)
    .orderBy(desc(testAttempts.lastHeartbeatAt));

  const summary = {
    totalAttempts: attemptRows.length,
    inProgressCount: 0,
    submittedCount: 0,
    autoSubmittedCount: 0,
    gradedCount: 0,
  };

  for (const row of attemptRows) {
    if (row.attempt.status === 'IN_PROGRESS') summary.inProgressCount += 1;
    else if (row.attempt.status === 'SUBMITTED') summary.submittedCount += 1;
    else if (row.attempt.status === 'AUTO_SUBMITTED') summary.autoSubmittedCount += 1;
    else if (row.attempt.status === 'GRADED') summary.gradedCount += 1;
  }

  const nowMs = Date.now();
  const filtered = statusFilter
    ? attemptRows.filter((row) => row.attempt.status === statusFilter)
    : attemptRows;

  const roster = filtered.map(({ attempt, studentName, studentEmail, answeredCount }) => {
    const heartbeatAgeMs = nowMs - attempt.lastHeartbeatAt.getTime();
    const connectionStatus =
      attempt.status !== 'IN_PROGRESS'
        ? 'FINISHED'
        : heartbeatAgeMs <= 30_000
          ? 'ACTIVE'
          : 'STALE';

    const remainingSeconds =
      attempt.status === 'IN_PROGRESS'
        ? Math.max(0, Math.floor((attempt.expiresAt.getTime() - nowMs) / 1000))
        : 0;

    return {
      attemptId: attempt.id,
      studentId: attempt.studentId,
      studentName,
      studentEmail,
      status: attempt.status,
      startedAt: attempt.startedAt.toISOString(),
      expiresAt: attempt.expiresAt.toISOString(),
      submittedAt: attempt.submittedAt?.toISOString() ?? null,
      lastHeartbeatAt: attempt.lastHeartbeatAt.toISOString(),
      remainingSeconds,
      connectionStatus,
      answeredCount,
      totalQuestionsCount,
    };
  });

  return {
    test: {
      id: test.id,
      title: test.title,
      durationSeconds: test.durationSeconds,
      startWindow: test.startWindow.toISOString(),
      endWindow: test.endWindow.toISOString(),
      isPublished: test.isPublished,
    },
    summary,
    roster,
  };
}

export async function getAdminAttemptAudit(attemptId: string) {
  const [attemptRow] = await db
    .select({
      attempt: testAttempts,
      studentName: users.fullName,
      studentEmail: users.email,
      testTitle: tests.title,
    })
    .from(testAttempts)
    .innerJoin(users, eq(testAttempts.studentId, users.id))
    .innerJoin(tests, eq(testAttempts.testId, tests.id))
    .where(eq(testAttempts.id, attemptId))
    .limit(1);

  if (!attemptRow) {
    throw Errors.notFound('ATTEMPT_NOT_FOUND', `Attempt ${attemptId} not found`);
  }

  const logs = await db
    .select({
      id: attemptEventLogs.id,
      questionId: attemptEventLogs.questionId,
      eventType: attemptEventLogs.eventType,
      previousValue: attemptEventLogs.previousValue,
      newValue: attemptEventLogs.newValue,
      createdAt: attemptEventLogs.createdAt,
      questionOrderIndex: questions.orderIndex,
      questionType: questions.questionType,
      sectionId: sections.id,
      sectionTitle: sections.title,
      sectionOrderIndex: sections.orderIndex,
    })
    .from(attemptEventLogs)
    .innerJoin(questions, eq(attemptEventLogs.questionId, questions.id))
    .innerJoin(sections, eq(questions.sectionId, sections.id))
    .where(eq(attemptEventLogs.attemptId, attemptId))
    .orderBy(asc(attemptEventLogs.createdAt), asc(attemptEventLogs.id));

  let previousTimestampMs = attemptRow.attempt.startedAt.getTime();

  const events = logs.map((log) => {
    const currentMs = log.createdAt.getTime();
    const elapsedSincePreviousSeconds = Math.max(
      0,
      Math.round((currentMs - previousTimestampMs) / 1000),
    );
    previousTimestampMs = currentMs;

    return {
      id: log.id,
      eventType: log.eventType,
      sectionId: log.sectionId,
      sectionTitle: log.sectionTitle,
      sectionOrderIndex: log.sectionOrderIndex,
      questionId: log.questionId,
      questionOrderIndex: log.questionOrderIndex,
      questionType: log.questionType,
      previousValue: log.previousValue,
      newValue: log.newValue,
      elapsedSincePreviousSeconds,
      serverTimestamp: log.createdAt.toISOString(),
    };
  });

  return {
    attempt: {
      id: attemptRow.attempt.id,
      testId: attemptRow.attempt.testId,
      testTitle: attemptRow.testTitle,
      studentId: attemptRow.attempt.studentId,
      studentName: attemptRow.studentName,
      studentEmail: attemptRow.studentEmail,
      status: attemptRow.attempt.status,
      startedAt: attemptRow.attempt.startedAt.toISOString(),
      expiresAt: attemptRow.attempt.expiresAt.toISOString(),
      submittedAt: attemptRow.attempt.submittedAt?.toISOString() ?? null,
    },
    totalEvents: events.length,
    events,
  };
}

export async function getAdminTestOverview(testId: string) {
  const [test] = await db.select().from(tests).where(eq(tests.id, testId)).limit(1);
  if (!test) {
    throw Errors.notFound('TEST_NOT_FOUND', `Test ${testId} not found`);
  }

  const [studentCountRow] = await db
    .select({
      totalRegisteredStudents: sql<number>`COUNT(*)::int`,
    })
    .from(users)
    .where(eq(users.role, 'STUDENT'));

  const attempts = await db
    .select()
    .from(testAttempts)
    .where(eq(testAttempts.testId, testId));

  const graded = attempts.filter((a) => a.status === 'GRADED' && a.totalScore !== null);
  const scores = graded.map((a) => Number(a.totalScore));
  const maxPossibleScore =
    graded.length > 0 && graded[0]?.maxScore !== null ? Number(graded[0]?.maxScore) : 0;

  const averageScore =
    scores.length > 0
      ? Number((scores.reduce((sum, s) => sum + s, 0) / scores.length).toFixed(2))
      : 0;
  const highestScore = scores.length > 0 ? Math.max(...scores) : 0;
  const lowestScore = scores.length > 0 ? Math.min(...scores) : 0;

  const buckets = [
    { label: '0-20%', minPct: -Infinity, maxPct: 20, count: 0 },
    { label: '20-40%', minPct: 20, maxPct: 40, count: 0 },
    { label: '40-60%', minPct: 40, maxPct: 60, count: 0 },
    { label: '60-80%', minPct: 60, maxPct: 80, count: 0 },
    { label: '80-100%', minPct: 80, maxPct: Infinity, count: 0 },
  ];

  for (const s of scores) {
    const pct = maxPossibleScore > 0 ? (s / maxPossibleScore) * 100 : 0;
    const bucket = buckets.find((b, idx) =>
      idx === 0 ? pct <= b.maxPct : pct > b.minPct && pct <= b.maxPct,
    );
    if (bucket) {
      bucket.count += 1;
    }
  }

  return {
    test: {
      id: test.id,
      title: test.title,
      isPublished: test.isPublished,
      resultsPublished: test.resultsPublished,
    },
    counts: {
      totalRegisteredStudents: studentCountRow?.totalRegisteredStudents ?? 0,
      startedCount: attempts.length,
      inProgressCount: attempts.filter((a) => a.status === 'IN_PROGRESS').length,
      submittedCount: attempts.filter(
        (a) => a.status === 'SUBMITTED' || a.status === 'AUTO_SUBMITTED' || a.status === 'GRADED',
      ).length,
      gradedCount: graded.length,
    },
    scores: {
      maxPossibleScore,
      averageScore,
      highestScore,
      lowestScore,
    },
    distribution: buckets.map(({ label, count }) => ({ label, count })),
  };
}

export async function getAdminTestQuestionStats(testId: string) {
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

  const gradedResponses = await db
    .select({
      questionId: attemptResponses.questionId,
      selectedAnswer: attemptResponses.selectedAnswer,
      isCorrect: attemptResponses.isCorrect,
      timeSpentSeconds: attemptResponses.timeSpentSeconds,
    })
    .from(attemptResponses)
    .innerJoin(testAttempts, eq(attemptResponses.attemptId, testAttempts.id))
    .where(and(eq(testAttempts.testId, testId), eq(testAttempts.status, 'GRADED')));

  const responsesByQuestion = new Map<string, typeof gradedResponses>();
  for (const r of gradedResponses) {
    const list = responsesByQuestion.get(r.questionId) ?? [];
    list.push(r);
    responsesByQuestion.set(r.questionId, list);
  }

  const questionStats = test.sections.flatMap((sec) =>
    sec.questions.map((q) => {
      const rows = responsesByQuestion.get(q.id) ?? [];
      const totalGradedAttempts = rows.length;
      const correctCount = rows.filter((r) => r.isCorrect === true).length;
      const incorrectCount = rows.filter((r) => r.isCorrect === false).length;
      const unattemptedCount = rows.filter((r) => r.selectedAnswer === null).length;
      const averageTimeSeconds =
        totalGradedAttempts > 0
          ? Number(
              (
                rows.reduce((sum, r) => sum + r.timeSpentSeconds, 0) / totalGradedAttempts
              ).toFixed(1),
            )
          : 0;

      const difficultyIndexPct =
        totalGradedAttempts > 0
          ? Number(((correctCount / totalGradedAttempts) * 100).toFixed(2))
          : 0;

      const optionSelectionCounts = new Map<string, number>();
      for (const r of rows) {
        if (
          r.selectedAnswer &&
          typeof r.selectedAnswer === 'object' &&
          'optionIds' in r.selectedAnswer &&
          Array.isArray(r.selectedAnswer.optionIds)
        ) {
          for (const optId of r.selectedAnswer.optionIds) {
            optionSelectionCounts.set(optId, (optionSelectionCounts.get(optId) ?? 0) + 1);
          }
        }
      }

      return {
        questionId: q.id,
        sectionId: sec.id,
        sectionTitle: sec.title,
        orderIndex: q.orderIndex,
        questionType: q.questionType,
        contentText: q.contentText,
        totalGradedAttempts,
        correctCount,
        incorrectCount,
        unattemptedCount,
        difficultyIndexPct,
        averageTimeSeconds,
        distractorBreakdown: q.options.map((opt) => ({
          optionId: opt.id,
          optionText: opt.optionText,
          orderIndex: opt.orderIndex,
          isCorrect: opt.isCorrect,
          selectedCount: optionSelectionCounts.get(opt.id) ?? 0,
        })),
      };
    }),
  );

  return {
    testId: test.id,
    testTitle: test.title,
    questions: questionStats,
  };
}