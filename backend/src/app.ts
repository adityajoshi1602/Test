import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { env } from './common/config/env.js';
import { globalErrorHandler } from './common/errors/index.js';
import { pingDb } from './common/db/index.js';
import { pingRedis, redis } from './common/redis/index.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { testsRoutes } from './modules/tests/tests.routes.js';
import { attemptsRoutes } from './modules/attempts/attempts.routes.js';
import { analyticsRoutes } from './modules/analytics/analytics.routes.js';

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
    },
  });

  await app.register(helmet);
  await app.register(cors, {
    origin: env.CORS_ORIGIN,
    credentials: true,
  });
  await app.register(cookie, {
    secret: env.COOKIE_SECRET,
  });

  await app.register(rateLimit, {
    global: true,
    max: 120,
    timeWindow: '1 minute',
    redis,
  });

  app.setErrorHandler(globalErrorHandler);

  const liveHandler = async (_request: unknown, reply: { status: (code: number) => { send: (body: unknown) => unknown } }) => {
    return reply.status(200).send({ status: 'ok', timestamp: new Date().toISOString() });
  };

  app.get('/health', liveHandler);
  app.get('/health/live', liveHandler);

  app.get('/health/ready', async (_request, reply) => {
    const [dbOk, redisOk] = await Promise.all([pingDb(), pingRedis()]);
    const ready = dbOk && redisOk;
    return reply.status(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'not_ready',
      checks: {
        postgres: dbOk ? 'up' : 'down',
        redis: redisOk ? 'up' : 'down',
      },
    });
  });

  await app.register(
    async (v1) => {
      await v1.register(authRoutes);
      await v1.register(testsRoutes);
      await v1.register(attemptsRoutes);
      await v1.register(analyticsRoutes);
    },
    { prefix: '/api/v1' },
  );

  return app;
}