import { eq, sql } from 'drizzle-orm';
import { db } from '../../common/db/index.js';
import { testAttempts, attemptResponses } from '../../common/db/schema.js';
import { rankingQueue } from '../../common/queues/index.js';
import { env } from '../../common/config/env.js';
import { logger } from '../../common/logger/index.js';
import { getGradingKey } from '../tests/tests.service.js';
import { evaluateQuestion } from './evaluator.js';

export async function gradeAttempt(attemptId: string): Promise<void> {
  const [attempt] = await db
    .select()
    .from(testAttempts)
    .where(eq(testAttempts.id, attemptId))
    .limit(1);

  if (!attempt) {
    logger.warn({ attemptId }, 'Grading skipped: attempt not found');
    return;
  }

  if (attempt.status === 'GRADED') {
    logger.info({ attemptId }, 'Grading skipped: attempt already graded');
    return;
  }

  if (attempt.status === 'IN_PROGRESS') {
    logger.warn({ attemptId }, 'Grading skipped: attempt is still IN_PROGRESS');
    return;
  }

  const gradingKey = await getGradingKey(attempt.testId);
  const responses = await db
    .select()
    .from(attemptResponses)
    .where(eq(attemptResponses.attemptId, attemptId));

  let totalScore = 0;
  let maxScore = 0;
  let correctCount = 0;
  let attemptedCount = 0;

  for (const q of Object.values(gradingKey.questionsById)) {
    maxScore += q.markingScheme.positive;
  }

  await db.transaction(async (tx) => {
    for (const resp of responses) {
      const question = gradingKey.questionsById[resp.questionId];
      if (!question) {
        continue;
      }

      const evalResult = evaluateQuestion(question, resp.selectedAnswer);
      totalScore += evalResult.marksAwarded;
      if (evalResult.isAttempted) {
        attemptedCount += 1;
      }
      if (evalResult.isCorrect === true) {
        correctCount += 1;
      }

      await tx
        .update(attemptResponses)
        .set({
          marksAwarded: evalResult.marksAwarded.toFixed(2),
          isCorrect: evalResult.isCorrect,
        })
        .where(eq(attemptResponses.id, resp.id));
    }

    const accuracyPercentage =
      attemptedCount === 0
        ? 0
        : Math.round((correctCount / attemptedCount) * 100 * 100) / 100;

    await tx
      .update(testAttempts)
      .set({
        status: 'GRADED',
        totalScore: totalScore.toFixed(2),
        maxScore: maxScore.toFixed(2),
        accuracyPercentage: accuracyPercentage.toFixed(2),
      })
      .where(eq(testAttempts.id, attemptId));
  });

  await rankingQueue.add(
    'recalculate-rankings',
    { testId: attempt.testId },
    {
      jobId: `rank-${attempt.testId}`,
      delay: env.RANK_DEBOUNCE_MS,
    },
  );

  logger.info({ attemptId, testId: attempt.testId, totalScore, maxScore }, 'Attempt graded');
}

export async function recalculateTestRankings(testId: string): Promise<void> {
  await db.execute(sql`
    WITH ranked_attempts AS (
      SELECT
        id,
        RANK() OVER (ORDER BY total_score DESC) AS computed_rank,
        COUNT(*) OVER () AS total_candidates
      FROM test_attempts
      WHERE test_id = ${testId}
        AND status = 'GRADED'
    )
    UPDATE test_attempts AS ta
    SET
      rank = ra.computed_rank,
      percentile = ROUND(
        ((ra.total_candidates - ra.computed_rank)::numeric / GREATEST(ra.total_candidates, 1)) * 100,
        2
      )
    FROM ranked_attempts AS ra
    WHERE ta.id = ra.id
  `);

  logger.info({ testId }, 'Test rankings and percentiles recalculated');
}
