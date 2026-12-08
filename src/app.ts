import express, { type Express } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import { redisLimiter } from './lib/rateLimit.js';
import cookieParser from 'cookie-parser';

import routes from './routes/index.js';
import { notFound } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';
import { httpLogger } from './config/logger/httpLogger.js';
import { requestContext } from './lib/requestContext.js';
import { env } from './config/env.js';
import { readiness } from './routes/ops.js';

export function createApp(): Express {
  const app = express();

  // Only trust X-Forwarded-For from known proxies; otherwise clients could spoof their IP
  // and dodge rate limits / poison audit logs.
  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');

  // First, so every response (even body-parse failures) gets a request id and a log line.
  app.use(httpLogger);
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));
  app.use(compression());
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(requestContext);

  // Probes sit before the /api rate limiter so a load balancer is never throttled.
  // Liveness (/health, /healthz): the process is up, no dependencies, for restarts.
  app.get(['/health', '/healthz'], (_req, res) => {
    res.json({ ok: true });
  });
  // Readiness (/ready, also /api/v1/health): 503 until the DB, Redis and storage all answer.
  app.get('/ready', readiness);

  // Counters in Redis: one shared limit across all API instances.
  app.use(
    '/api',
    redisLimiter('api', {
      windowMs: 60_000,
      limit: env.NODE_ENV === 'test' ? 10_000 : 300,
      message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests' } },
    })
  );

  app.use('/api/v1', routes);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
