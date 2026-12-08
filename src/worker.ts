/**
 * Background worker (run separately from the API: `npm run worker`):
 *  - drains the transactional outbox (domain events -> notifications),
 *  - sends emails from the BullMQ queue with retries,
 *  - re-enqueues emails stuck in PENDING.
 * Safe to run several instances: outbox rows are claimed with SKIP LOCKED, jobs by BullMQ.
 */
import { Worker } from "bullmq";
import { setTimeout as sleep } from "node:timers/promises";
import { env } from "./config/env.js";
import { logger } from "./config/logger/logger.js";
import { prisma } from "./lib/prisma.js";
import { EMAIL_QUEUE, closeQueues, redisConnection, type EmailJob } from "./lib/queue.js";
import { deliverEmail, markEmailFailed } from "./modules/notification/services/notification.service.js";
import { drainOutbox, requeueStuckEmails } from "./worker/outbox.js";

let running = true;

const emailWorker = new Worker<EmailJob>(EMAIL_QUEUE, (job) => deliverEmail(job.data.notificationId), {
  connection: redisConnection(true),
  prefix: env.QUEUE_PREFIX,
  concurrency: 5,
});
emailWorker.on("failed", (job, err) => {
  if (!job) return;
  const final = job.attemptsMade >= (job.opts.attempts ?? 1);
  logger.warn({ err, notificationId: job.data.notificationId, attempt: job.attemptsMade }, final ? "email failed permanently" : "email failed, will retry");
  if (final) {
    markEmailFailed(job.data.notificationId, err.message).catch((e) =>
      logger.error({ err: e, notificationId: job.data.notificationId }, "could not mark email failed")
    );
  }
});

async function outboxLoop() {
  let lastSweep = 0;
  while (running) {
    try {
      const handled = await drainOutbox();
      if (Date.now() - lastSweep > 60_000) {
        lastSweep = Date.now();
        const requeued = await requeueStuckEmails();
        if (requeued) logger.info({ requeued }, "re-enqueued stuck emails");
      }
      if (handled === 0) await sleep(1_000); // idle: poll once a second
    } catch (err) {
      logger.error({ err }, "outbox loop error");
      await sleep(5_000);
    }
  }
}

const loop = outboxLoop();
logger.info(`worker started [${env.NODE_ENV}] queue prefix "${env.QUEUE_PREFIX}"`);

async function shutdown(signal: string) {
  logger.info(`${signal}: stopping worker`);
  running = false;
  setTimeout(() => process.exit(1), 15_000).unref();
  await Promise.allSettled([loop, emailWorker.close(), closeQueues()]);
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
