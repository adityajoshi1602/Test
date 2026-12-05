import { Queue } from 'bullmq';
import { createBullMQConnection } from '../redis/index.js';

export const QUEUE_NAMES = {
  AUTO_SUBMIT: 'attempt-auto-submit',
  GRADING: 'attempt-grading',
  RANKING: 'test-ranking',
} as const;

export interface AutoSubmitJobData {
  attemptId: string;
}

export interface GradingJobData {
  attemptId: string;
}

export interface RankingJobData {
  testId: string;
}

const connection = createBullMQConnection();

export const autoSubmitQueue = new Queue<AutoSubmitJobData>(QUEUE_NAMES.AUTO_SUBMIT, {
  connection,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: true,
    removeOnFail: 100,
  },
});

export const gradingQueue = new Queue<GradingJobData>(QUEUE_NAMES.GRADING, {
  connection,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: true,
    removeOnFail: 100,
  },
});

export const rankingQueue = new Queue<RankingJobData>(QUEUE_NAMES.RANKING, {
  connection,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: true,
    removeOnFail: 100,
  },
});

export async function closeQueues(): Promise<void> {
  await Promise.all([
    autoSubmitQueue.close(),
    gradingQueue.close(),
    rankingQueue.close(),
  ]);
  await connection.quit();
}
