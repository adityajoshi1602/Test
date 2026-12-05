import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db, closeDb } from './index.js';
import { logger } from '../logger/index.js';

async function reset(): Promise<void> {
  logger.info('Resetting database schema...');
  await db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE;`);
  await db.execute(sql`CREATE SCHEMA public;`);
  await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE;`);
  logger.info('Running Drizzle migrations...');
  await migrate(db, { migrationsFolder: './drizzle' });
  logger.info('Database reset complete.');
}

reset()
  .catch((err) => {
    logger.error({ err }, 'Database reset failed');
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
