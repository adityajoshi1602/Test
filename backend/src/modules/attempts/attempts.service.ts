import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../common/db/index.js';
import {
  tests,
  testAttempts,
  attemptResponses,
  attemptEventLogs,
} from '../../common/db/schema.js';
import { redis } from '../../common/redis/index.js';
import { autoSubmitQueue, gradingQueue } from '../../common/queues/index.js';
import { env } from '../../common/config/env.js';
import { Errors } from '../../common/errors/index.js';
import type { SelectedAnswer, SyncAttemptInput } from '../../common/schemas/index.js';
import { getGradingKey, getStudentPaper, type GradingQuestion } from '../tests/tests.service.js';
import { clampTimeDelta } from './timeClamp.js';

const IDEMPOTENCY_TTL_SECONDS = 86_400;
const syncIdemKey = (attemptId: string, key: string) => `sync:idem:${attemptId}:${key}`;

function validateSelectedAnswerForQuestion(
  question: GradingQuestion,
  selectedAnswer: SelectedAnswer | null | undefined,
): SelectedAnswer | null {
  if (selectedAnswer === undefined || selectedAnswer === null) {
    return null;
  }

  const validOptionSet = new Set(question.optionIds);

  switch (question.questionType) {
    case 'SINGLE_CHOICE': {
      if (!('optionIds' in selectedAnswer) || selectedAnswer.optionIds.length !== 1) {
        throw Errors.badRequest(
          'INVALID_ANSWER_FORMAT',
          'SINGLE_CHOICE requires exactly 1 optionId in optionIds',
        );
      }
      const optId = selectedAnswer.optionIds[0]!;
      if (!validOptionSet.has(optId)) {
        throw Errors.badRequest('INVALID_OPTION_ID', `Option ${optId} does not belong to question`);
      }
      return { optionIds: [optId] };
    }

    case 'MULTIPLE_CHOICE': {
      if (!('optionIds' in selectedAnswer)) {
        throw Errors.badRequest(
          'INVALID_ANSWER_FORMAT',
          'MULTIPLE_CHOICE requires optionIds array',
        );
      }
      const uniqueIds = [...new Set(selectedAnswer.optionIds)];
      for (const optId of uniqueIds) {
        if (!validOptionSet.has(optId)) {
          throw Errors.badRequest(
            'INVALID_OPTION_ID',
            `Option ${optId} does not belong to question`,
          );
        }
      }
      if (uniqueIds.length === 0) {
        return null;
      }
      return { optionIds: uniqueIds.sort() };
    }

    case 'INTEGER': {
      if (!('value' in selectedAnswer) || !Number.isInteger(selectedAnswer.value)) {
        throw Errors.badRequest('INVALID_ANSWER_FORMAT', 'INTEGER requires an integer value');
      }
      return { value: selectedAnswer.value };
    }

    case 'DECIMAL': {
      if (!('value' in selectedAnswer) || !Number.isFinite(selectedAnswer.value)) {
        throw Errors.badRequest('INVALID_ANSWER_FORMAT', 'DECIMAL requires a finite numeric value');
      }
      return { value: selectedAnswer.value };
    }
  }
}

export async function startAttempt(testId: string, studentId: string) {
  const now = new Date();

  const [test] = await db.select().from(tests).where(eq(tests.id, testId)).limit(1);
  if (!test) {
    throw Errors.notFound('TEST_NOT_FOUND', `Test ${testId} not found`);
  }
  if (!test.isPublished) {
    throw Errors.forbidden('TEST_NOT_PUBLISHED', 'This test is not published yet');
  }
  if (now < test.startWindow || now >= test.endWindow) {
    throw Errors.badRequest('OUTSIDE_TEST_WINDOW', 'Test is not currently open for attempts');
  }

  const [existing] = await db
    .select()
    .from(testAttempts)
    .where(and(eq(testAttempts.testId, testId), eq(testAttempts.studentId, studentId)))
    .limit(1);

  if (existing) {
    if (existing.status !== 'IN_PROGRESS') {
      throw Errors.conflict(
        'ATTEMPT_ALREADY_COMPLETED',
        'You have already completed this test',
      );
    }
    if (now >= existing.expiresAt) {
      await autoSubmitQueue.add(
        'auto-submit',
        { attemptId: existing.id },
        { jobId: `autosubmit-${existing.id}` },
      );
      throw Errors.conflict('ATTEMPT_EXPIRED', 'Your attempt time has expired');
    }

    const [paper, responses] = await Promise.all([
      getStudentPaper(testId),
      db
        .select()
        .from(attemptResponses)
        .where(eq(attemptResponses.attemptId, existing.id)),
    ]);

    return {
      resumed: true,
      attempt: existing,
      paper,
      responses,
      serverNow: now.toISOString(),
    };
  }

  const paper = await getStudentPaper(testId);
  const allQuestionIds = paper.sections.flatMap((s) => s.questions.map((q) => q.id));

  const expiresAt = new Date(
    Math.min(now.getTime() + test.durationSeconds * 1000, test.endWindow.getTime()),
  );

  const created = await db.transaction(async (tx) => {
    const [attempt] = await tx
      .insert(testAttempts)
      .values({
        testId,
        studentId,
        status: 'IN_PROGRESS',
        startedAt: now,
        expiresAt,
        lastHeartbeatAt: now,
      })
      .returning();

    if (!attempt) {
      throw Errors.internal('Failed to create test attempt');
    }

    const responses =
      allQuestionIds.length > 0
        ? await tx
            .insert(attemptResponses)
            .values(
              allQuestionIds.map((questionId) => ({
                attemptId: attempt.id,
                questionId,
                status: 'NOT_VISITED' as const,
                timeSpentSeconds: 0,
                changeCount: 0,
              })),
            )
            .returning()
        : [];

    return { attempt, responses };
  });

  const delayMs = Math.max(0, expiresAt.getTime() - Date.now() + env.AUTO_SUBMIT_GRACE_MS);
  await autoSubmitQueue.add(
    'auto-submit',
    { attemptId: created.attempt.id },
    {
      jobId: `autosubmit-${created.attempt.id}`,
      delay: delayMs,
    },
  );

  return {
    resumed: false,
    attempt: created.attempt,
    paper,
    responses: created.responses,
    serverNow: now.toISOString(),
  };
}

export async function syncAttempt(
  attemptId: string,
  studentId: string,
  input: SyncAttemptInput,
) {
  const idemKey = syncIdemKey(attemptId, input.idempotencyKey);
  const cached = await redis.get(idemKey);
  if (cached) {
    if (cached === 'PROCESSING') {
      throw Errors.conflict('SYNC_IN_PROGRESS', 'Sync request with this idempotencyKey is in flight');
    }
    return JSON.parse(cached) as Record<string, unknown>;
  }

  const locked = await redis.set(idemKey, 'PROCESSING', 'EX', 30, 'NX');
  if (!locked) {
    throw Errors.conflict('SYNC_IN_PROGRESS', 'Sync request with this idempotencyKey is in flight');
  }

  try {
    const now = new Date();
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
    if (attempt.status !== 'IN_PROGRESS') {
      throw Errors.conflict('ATTEMPT_NOT_IN_PROGRESS', `Attempt is already ${attempt.status}`);
    }
    if (now > attempt.expiresAt) {
      await autoSubmitQueue.add(
        'auto-submit',
        { attemptId },
        { jobId: `autosubmit-${attemptId}` },
      );
      throw Errors.conflict('ATTEMPT_EXPIRED', 'Attempt deadline has expired');
    }

    const gradingKey = await getGradingKey(attempt.testId);
    const question = gradingKey.questionsById[input.activeQuestionId];
    if (!question) {
      throw Errors.badRequest(
        'INVALID_QUESTION_ID',
        `Question ${input.activeQuestionId} does not belong to this test`,
      );
    }

    let normalizedNextAnswer: SelectedAnswer | null | undefined;
    if (input.action === 'CLEAR_ANSWER') {
      normalizedNextAnswer = null;
    } else if (input.action === 'SAVE_ANSWER') {
      normalizedNextAnswer = validateSelectedAnswerForQuestion(question, input.selectedAnswer);
    } else if (input.selectedAnswer !== undefined) {
      normalizedNextAnswer = validateSelectedAnswerForQuestion(question, input.selectedAnswer);
    }

    const result = await db.transaction(async (tx) => {
      const lockedRows = await tx.execute<{
        id: string;
        selected_answer: SelectedAnswer | null;
        status: 'NOT_VISITED' | 'NOT_ANSWERED' | 'ANSWERED' | 'MARKED_FOR_REVIEW';
        time_spent_seconds: number;
        change_count: number;
      }>(sql`
        SELECT id, selected_answer, status, time_spent_seconds, change_count
        FROM attempt_responses
        WHERE attempt_id = ${attemptId} AND question_id = ${input.activeQuestionId}
        FOR UPDATE
      `);

      const current = lockedRows.rows[0];
      if (!current) {
        throw Errors.notFound('RESPONSE_NOT_FOUND', 'Question response row not found');
      }

      const totalsResult = await tx.execute<{ total_time: string }>(sql`
        SELECT COALESCE(SUM(time_spent_seconds), 0)::text AS total_time
        FROM attempt_responses
        WHERE attempt_id = ${attemptId}
      `);
      const totalRecordedTimeSec = Number(totalsResult.rows[0]?.total_time ?? 0);

      const clampedDelta = clampTimeDelta({
        requestedDeltaSec: input.timeSpentDeltaSeconds,
        nowMs: now.getTime(),
        lastHeartbeatMs: attempt.lastHeartbeatAt.getTime(),
        startedAtMs: attempt.startedAt.getTime(),
        totalRecordedTimeSec,
      });

      const sectionLimit = gradingKey.sectionTimeLimitsByQuestionId[input.activeQuestionId];
      if (sectionLimit !== null && sectionLimit !== undefined) {
        const sectionQuestionIds = Object.values(gradingKey.questionsById)
          .filter((q) => q.sectionId === question.sectionId)
          .map((q) => q.id);

        if (sectionQuestionIds.length > 0) {
          const sectionTimeRes = await tx.execute<{ section_time: string }>(sql`
            SELECT COALESCE(SUM(time_spent_seconds), 0)::text AS section_time
            FROM attempt_responses
            WHERE attempt_id = ${attemptId}
              AND question_id IN (${sql.join(sectionQuestionIds.map((id) => sql`${id}`), sql`, `)})
          `);
          const sectionTimeSpent = Number(sectionTimeRes.rows[0]?.section_time ?? 0);
          if (sectionTimeSpent + clampedDelta > sectionLimit && input.action === 'SAVE_ANSWER') {
            throw Errors.unprocessable(
              'SECTION_TIME_EXCEEDED',
              'Section time limit has been reached for this section',
            );
          }
        }
      }

      const prevAnswer = current.selected_answer ?? null;
      const nextAnswer =
        normalizedNextAnswer === undefined ? prevAnswer : normalizedNextAnswer;
      const answerChanged = JSON.stringify(prevAnswer) !== JSON.stringify(nextAnswer);

      let nextStatus = current.status;
      let eventType: 'OPENED' | 'ANSWER_CHANGED' | 'CLEARED' | 'MARKED_REVIEW' | 'HEARTBEAT' =
        'HEARTBEAT';

      if (input.action === 'CLEAR_ANSWER') {
        nextStatus = 'NOT_ANSWERED';
        eventType = 'CLEARED';
      } else if (input.action === 'MARK_REVIEW') {
        nextStatus = 'MARKED_FOR_REVIEW';
        eventType = 'MARKED_REVIEW';
      } else if (input.action === 'SAVE_ANSWER') {
        nextStatus = nextAnswer !== null ? 'ANSWERED' : 'NOT_ANSWERED';
        eventType = answerChanged ? 'ANSWER_CHANGED' : 'HEARTBEAT';
      } else if (input.action === 'VISIT') {
        if (current.status === 'NOT_VISITED') {
          nextStatus = 'NOT_ANSWERED';
          eventType = 'OPENED';
        } else {
          eventType = 'HEARTBEAT';
        }
      }

      const nextChangeCount = current.change_count + (answerChanged ? 1 : 0);
      const nextTimeSpent = current.time_spent_seconds + clampedDelta;

      const [updatedResponse] = await tx
        .update(attemptResponses)
        .set({
          selectedAnswer: nextAnswer,
          status: nextStatus,
          timeSpentSeconds: nextTimeSpent,
          changeCount: nextChangeCount,
        })
        .where(eq(attemptResponses.id, current.id))
        .returning();

      await tx.insert(attemptEventLogs).values({
        attemptId,
        questionId: input.activeQuestionId,
        eventType,
        previousValue: prevAnswer,
        newValue: nextAnswer,
        createdAt: now,
      });

      await tx
        .update(testAttempts)
        .set({ lastHeartbeatAt: now })
        .where(eq(testAttempts.id, attemptId));

      return {
        response: updatedResponse,
        clampedDeltaSeconds: clampedDelta,
        serverNow: now.toISOString(),
      };
    });

    await redis.set(idemKey, JSON.stringify(result), 'EX', IDEMPOTENCY_TTL_SECONDS);
    return result;
  } catch (err) {
    await redis.del(idemKey);
    throw err;
  }
}

export async function submitAttempt(attemptId: string, studentId: string) {
  const [existing] = await db
    .select({
      id: testAttempts.id,
      studentId: testAttempts.studentId,
      status: testAttempts.status,
    })
    .from(testAttempts)
    .where(eq(testAttempts.id, attemptId))
    .limit(1);

  if (!existing) {
    throw Errors.notFound('ATTEMPT_NOT_FOUND', `Attempt ${attemptId} not found`);
  }
  if (existing.studentId !== studentId) {
    throw Errors.forbidden('ATTEMPT_OWNERSHIP_DENIED', 'You do not own this attempt');
  }

  const updated = await db.execute<{
    id: string;
    status: string;
    submitted_at: Date;
  }>(sql`
    UPDATE test_attempts
    SET status = 'SUBMITTED',
        submitted_at = LEAST(NOW(), expires_at)
    WHERE id = ${attemptId}
      AND student_id = ${studentId}
      AND status = 'IN_PROGRESS'
    RETURNING id, status, submitted_at
  `);

  const row = updated.rows[0];
  if (!row) {
    throw Errors.conflict(
      'ATTEMPT_NOT_IN_PROGRESS',
      `Attempt ${attemptId} is already ${existing.status}`,
    );
  }

  try {
    const job = await autoSubmitQueue.getJob(`autosubmit-${attemptId}`);
    if (job) {
      await job.remove();
    }
  } catch {
    // Ignore if job already ran or was removed
  }

  await gradingQueue.add(
    'grade-attempt',
    { attemptId },
    { jobId: `grade-${attemptId}` },
  );

  return {
    attemptId: row.id,
    status: row.status,
    submittedAt:
      row.submitted_at instanceof Date ? row.submitted_at.toISOString() : row.submitted_at,
  };
}
