/**
 * Operational endpoints: readiness (every dependency) and Prometheus metrics (token-protected).
 * Liveness without dependencies stays at /healthz (app.ts) for container restarts.
 */
import { timingSafeEqual } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { prisma } from "../lib/prisma.js";
import { limiterRedis } from "../lib/rateLimit.js";
import { checkStorage } from "../lib/storage.js";
import { getEmailQueue } from "../lib/queue.js";
import { env } from "../config/env.js";

const opsRouter = Router();

const probe = async (fn: () => Promise<unknown>, ms = 2_000) => {
  try {
    await Promise.race([fn(), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);
    return "up" as const;
  } catch {
    return "down" as const;
  }
};

/** Readiness: 200 only when the database, Redis and document storage all answer. */
export async function readiness(_req: Request, res: Response) {
  const [db, redis, storage] = await Promise.all([probe(() => prisma.$queryRaw`SELECT 1`), probe(() => limiterRedis().ping()), probe(checkStorage)]);
  const ok = db === "up" && redis === "up" && storage === "up";
  if (ok) return res.json({ success: true, data: { status: "ok", db, redis, storage } });
  res.status(503).json({ success: false, error: { code: "UNAVAILABLE", message: `Unavailable: ${Object.entries({ db, redis, storage }).filter(([, v]) => v === "down").map(([k]) => k).join(", ")}` } });
}
opsRouter.get("/health", readiness);

function authorizedForMetrics(req: Request): boolean {
  if (!env.METRICS_TOKEN) return false;
  const given = Buffer.from(req.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${env.METRICS_TOKEN}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const gauge = (name: string, help: string, value: number, labels = "") => `# HELP ${name} ${help}\n# TYPE ${name} gauge\n${name}${labels} ${value}\n`;

/** Prometheus text format: backlog and failure signals worth alerting on. */
opsRouter.get("/metrics", async (req, res) => {
  if (!authorizedForMetrics(req)) return res.status(404).json({ success: false, error: { code: "NOT_FOUND", message: "Not found" } });
  const now = Date.now();
  const [pending, oldest, dead, stuckEmail, jobs] = await Promise.all([
    prisma.outboxEvent.count({ where: { processedAt: null } }),
    prisma.outboxEvent.findFirst({ where: { processedAt: null }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    prisma.outboxEvent.count({ where: { processedAt: { not: null }, lastError: { not: null } } }),
    prisma.notification.count({ where: { emailStatus: "PENDING", createdAt: { lt: new Date(now - 15 * 60_000) } } }),
    getEmailQueue().getJobCounts("waiting", "active", "delayed", "failed"),
  ]);
  res.type("text/plain; version=0.0.4").send(
    gauge("school_outbox_pending", "Domain events not yet handled", pending) +
      gauge("school_outbox_oldest_pending_seconds", "Age of the oldest unhandled event (0 if none)", oldest ? Math.round((now - oldest.createdAt.getTime()) / 1000) : 0) +
      gauge("school_outbox_dead_letters", "Events that exhausted their retries", dead) +
      gauge("school_email_pending_over_15m", "Notification emails still unsent after 15 minutes", stuckEmail) +
      Object.entries(jobs).map(([state, n]) => gauge("school_email_queue_jobs", "Email queue jobs by state", n, `{state="${state}"}`)).join("") +
      gauge("school_process_uptime_seconds", "API process uptime", Math.round(process.uptime())) +
      gauge("school_process_rss_bytes", "Resident memory", process.memoryUsage().rss)
  );
});

export { opsRouter };
