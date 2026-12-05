import { Worker } from 'bullmq';
import { sql } from 'drizzle-orm';
import { db, closeDb } from '../common/db/index.js';
import { createBullMQConnection, closeRedis } from '../common/redis/index.js';
import {
  QUEUE_NAMES,
  gradingQueue,
  closeQueues,
  type AutoSubmitJobData,
  type GradingJobData,
  type RankingJobData,
} from '../common/queues/index.js';
import { logger } from '../common/logger/index.js';
import { gradeAttempt, recalculateTestRankings } from '../modules/grading/grading.service.js';

const workerConnection = createBullMQConnection();

const autoSubmitWorker = new Worker<AutoSubmitJobData>(
  QUEUE_NAMES.AUTO_SUBMIT,
  async (job) => {
    const { attemptId } = job.data;
    const updated = await db.execute<{ id: string }>(sql`
      UPDATE test_attempts
      SET status = 'AUTO_SUBMITTED',
          submitted_at = expires_at
      WHERE id = ${attemptId}
        AND status = 'IN_PROGRESS'
      RETURNING id
    `);

    if (updated.rows.length > 0) {
      await gradingQueue.add(
        'grade-attempt',
        { attemptId },
        { jobId: `grade-${attemptId}` },
      );
      logger.info({ attemptId }, 'Attempt auto-submitted and queued for grading');
    } else {
      logger.debug({ attemptId }, 'Auto-submit skipped: attempt not IN_PROGRESS');
    }
  },
  { connection: workerConnection, concurrency: 10 },
);

const gradingWorker = new Worker<GradingJobData>(
  QUEUE_NAMES.GRADING,
  async (job) => {
    await gradeAttempt(job.data.attemptId);
  },
  { connection: workerConnection, concurrency: 10 },
);

const rankingWorker = new Worker<RankingJobData>(
  QUEUE_NAMES.RANKING,
  async (job) => {
    await recalculateTestRankings(job.data.testId);
  },
  { connection: workerConnection, concurrency: 2 },
);

for (const worker of [autoSubmitWorker, gradingWorker, rankingWorker]) {
  worker.on('failed', (job, err) => {
    logger.error({ queue: worker.name, jobId: job?.id, err }, 'Worker job failed');
  });
}

logger.info('BullMQ workers started (auto-submit, grading, ranking)');

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Shutting down BullMQ workers...');
  await Promise.all([
    autoSubmitWorker.close(),
    gradingWorker.close(),
    rankingWorker.close(),
  ]);
  await closeQueues();
  await workerConnection.quit();
  await closeRedis();
  await closeDb();
  logger.info('Workers shut down cleanly');
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
