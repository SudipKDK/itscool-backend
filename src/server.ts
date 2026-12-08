import type { Server } from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger/logger.js';
import { prisma } from './lib/prisma.js';
import { ensureBucket } from './lib/storage.js';
import { closeLimiterRedis } from './lib/rateLimit.js';

const app = createApp();

const server: Server = app.listen(env.PORT, () => {
  logger.info(`listening on :${env.PORT} [${env.NODE_ENV}]`);
});

// Dev convenience: create the document bucket. Production buckets are provisioned (and locked down) separately.
if (env.NODE_ENV !== 'production') {
  ensureBucket().catch((err: unknown) => logger.warn({ err }, 'document storage unavailable: uploads will fail until it is reachable'));
}

// Slightly above typical load-balancer idle timeouts to avoid 502s on reused connections.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

let shuttingDown = false;
function shutdown(reason: string, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${reason}: closing server`);
  setTimeout(() => process.exit(1), 10_000).unref();
  server.close(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await closeLimiterRedis();
    process.exit(code);
  });
  server.closeIdleConnections();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason: unknown) => {
  logger.fatal({ err: reason }, 'unhandledRejection');
  shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaughtException');
  shutdown('uncaughtException', 1);
});
