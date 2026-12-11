/**
 * Rate limiters whose counters live in Redis, so every API instance enforces one shared limit
 * (in-memory counters would multiply the limit by the number of instances).
 */
import rateLimit, { type Options } from "express-rate-limit";
import type { RequestHandler } from "express";
import { RedisStore, type RedisReply } from "rate-limit-redis";
import { Redis } from "ioredis";
import { env } from "../config/env.js";
import { logger } from "../config/logger/logger.js";

let client: Redis | null = null;
/** One lazily created connection for all limiters; closed on shutdown. */
export function limiterRedis(): Redis {
  // commandTimeout: while Redis is down, queued commands would otherwise wait for a reconnect and
  // hang every request; failing after 500 ms lets limiters fail open (or fall back) instead.
  client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: false, commandTimeout: 500 });
  return client;
}
export async function closeLimiterRedis(): Promise<void> {
  await client?.quit().catch(() => undefined);
  client = null;
}

/**
 * `name` keeps each limiter's counters apart; QUEUE_PREFIX keeps environments apart in one Redis.
 * By default a Redis outage fails open, so it can't take every route down with 500s. With
 * `memoryFallback` (credential endpoints) it falls back to a per-instance in-memory limit instead,
 * so brute force and reset-email floods stay throttled while Redis is down.
 */
/**
 * express-rate-limit calls decrement (skipSuccessfulRequests) without awaiting or catching it, so a Redis timeout there
 * became an unhandled rejection, which shuts the server down. A missed decrement only over-counts one attempt.
 */
class SafeRedisStore extends RedisStore {
  override async decrement(key: string): Promise<void> {
    await super.decrement(key).catch((err: unknown) => logger.warn({ err }, "rate limiter decrement failed"));
  }
}

export function redisLimiter(name: string, options: Partial<Options>, { memoryFallback = false } = {}): RequestHandler {
  const base = { standardHeaders: "draft-8", legacyHeaders: false, ...options } as const;
  const shared = rateLimit({
    ...base,
    passOnStoreError: !memoryFallback,
    store: new SafeRedisStore({
      prefix: `${env.QUEUE_PREFIX}:rl:${name}:`,
      sendCommand: (command: string, ...args: string[]) => limiterRedis().call(command, ...args) as Promise<RedisReply>,
    }),
  });
  if (!memoryFallback) return shared;
  const local = rateLimit(base);
  return (req, res, next) => shared(req, res, (err?: unknown) => (err ? local(req, res, next) : next()));
}
