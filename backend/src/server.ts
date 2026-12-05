import { buildApp } from './app.js';
import { env } from './common/config/env.js';
import { closeDb } from './common/db/index.js';
import { closeRedis } from './common/redis/index.js';
import { closeQueues } from './common/queues/index.js';
import { logger } from './common/logger/index.js';

async function start(): Promise<void> {
  const app = await buildApp();

  await app.listen({ port: env.PORT, host: env.HOST });
  logger.info({ port: env.PORT, host: env.HOST }, 'CBT API server listening');

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down API server...');
    try {
      await app.close();
      await closeQueues();
      await closeRedis();
      await closeDb();
      logger.info('API server shut down cleanly');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'Error during API server shutdown');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

start().catch((err) => {
  logger.error({ err }, 'Failed to start API server');
  process.exit(1);
});
