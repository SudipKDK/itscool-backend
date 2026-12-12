import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../app.js";
import { prisma, type Db } from "../lib/prisma.js";
import { ensureBucket } from "../lib/storage.js";
import { closeLimiterRedis, limiterRedis } from "../lib/rateLimit.js";

export type ApiResponse = { status: number; body: any; headers: Headers };

let server: Server;
let baseUrl: string;

export async function startServer(): Promise<void> {
  await resetDatabase();
  await ensureBucket();
  // Fresh rate-limit counters per test file (test keys are prefixed "test:", never dev ones).
  const keys = await limiterRedis().keys("test:rl:*");
  if (keys.length) await limiterRedis().del(...keys);
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** The server origin, for routes outside /api/v1 (health probes). */
export const origin = () => baseUrl;

export async function stopServer(): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await prisma.$disconnect();
  await closeLimiterRedis();
}

/** Wipe every table except the migrations ledger. */
export async function resetDatabase(): Promise<void> {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length) {
    await prisma.$executeRawUnsafe(
      `TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`
    );
  }
}

export async function api(
  method: string,
  path: string,
  opts: { token?: string; school?: string; body?: unknown; rawBody?: string | Uint8Array; headers?: Record<string, string> } = {}
): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.school) headers["x-school-id"] = opts.school;
  const res = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers,
    body: opts.rawBody ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
  });
  const text = await res.text();
  const json = res.headers.get("content-type")?.includes("json");
  return { status: res.status, body: !text ? null : json ? JSON.parse(text) : text, headers: res.headers };
}

let seq = 0;
export const uniqueEmail = (prefix = "user") => `${prefix}.${Date.now()}.${++seq}@test.local`;

/**
 * Register a user and return their access token, id and refresh cookie. The email counts as
 * confirmed unless `confirmed: false`, since only confirmed accounts can be linked to a school.
 */
export async function registerUser(email = uniqueEmail(), { confirmed = true } = {}) {
  const res = await api("POST", "/auth/register", { body: { email, password: "Password123!" } });
  if (res.status !== 201) throw new Error(`register failed: ${JSON.stringify(res.body)}`);
  const id = res.body.data.user.id as string;
  if (confirmed) await prisma.user.update({ where: { id }, data: { emailVerifiedAt: new Date() } });
  return {
    email,
    id,
    token: res.body.data.accessToken as string,
    cookie: res.headers.get("set-cookie") ?? "",
  };
}

/** A fresh school with its admin. */
export async function createSchool(name = "Test School") {
  const admin = await registerUser(uniqueEmail("admin"));
  const res = await api("POST", "/schools", { token: admin.token, body: { name } });
  if (res.status !== 201) throw new Error(`create school failed: ${JSON.stringify(res.body)}`);
  return { admin, schoolId: res.body.data.id as string };
}

export function expectOk(res: ApiResponse, status = 200): any {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body?.data;
}

/**
 * Race `request` against a concurrent transaction: `change` runs (and row-locks what it updates)
 * in a transaction held open while the request starts, then commits. Without row locking on the
 * request's side, it would write against the stale state before the commit.
 */
export async function racedAgainst<T>(change: (tx: Db) => Promise<unknown>, request: () => Promise<T>): Promise<T> {
  let pending!: Promise<T>;
  await prisma.$transaction(
    async (tx) => {
      await change(tx);
      pending = request();
      await new Promise((r) => setTimeout(r, 300)); // give the request time to reach its lock
    },
    { timeout: 10_000 }
  );
  return pending;
}

/** The date n school days before today, as YYYY-MM-DD. Saturdays are skipped: there are no registers then. */
export function schoolDay(n = 0): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  if (d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  for (let left = n; left > 0; ) {
    d.setUTCDate(d.getUTCDate() - 1);
    if (d.getUTCDay() !== 6) left--;
  }
  return d.toISOString().slice(0, 10);
}
