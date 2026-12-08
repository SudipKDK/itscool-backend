import { Queue, type ConnectionOptions } from "bullmq";
import { env } from "../config/env.js";

export const EMAIL_QUEUE = "email";
export type EmailJob = { notificationId: string };

/**
 * Connection *options*, not a client instance: BullMQ then owns its connections and closes them
 * on close() (a passed-in instance is treated as shared and left open, keeping the process alive).
 * Workers need maxRetriesPerRequest: null (they block on Redis); queues fail fast instead.
 */
export function redisConnection(forWorker = false): ConnectionOptions {
  const u = new URL(env.REDIS_URL);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: Number(u.pathname.slice(1) || 0),
    tls: u.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: forWorker ? null : 3,
  };
}

let emailQueue: Queue<EmailJob> | null = null;

/** Created on first use, so processes that never send email never connect to Redis. */
export function getEmailQueue(): Queue<EmailJob> {
  emailQueue ??= new Queue<EmailJob>(EMAIL_QUEUE, {
    connection: redisConnection(),
    prefix: env.QUEUE_PREFIX,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: "exponential", delay: 10_000 },
      removeOnComplete: 1_000,
      removeOnFail: 5_000,
    },
  });
  return emailQueue;
}

/** Job id = notification id, so enqueueing the same email twice is a no-op. */
export const enqueueEmail = (notificationId: string) =>
  getEmailQueue().add("send", { notificationId }, { jobId: notificationId });

export async function closeQueues(): Promise<void> {
  await emailQueue?.close();
  emailQueue = null;
}
