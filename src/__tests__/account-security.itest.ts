/**
 * Phase K: password reset, email verification, lockout, login history, shared rate limits.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, origin, registerUser, startServer, stopServer, uniqueEmail } from "./helpers.js";
import { unsentMail } from "../lib/mailer.js";
import { prisma } from "../lib/prisma.js";
import { limiterRedis } from "../lib/rateLimit.js";
import { closeQueues } from "../lib/queue.js";

/**
 * Emails go out after the response. Wait until more than `seen` matching emails exist for `to`
 * and return the link token from the newest one.
 */
async function linkTokenFor(to: string, subject: RegExp, seen = 0): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const mails = unsentMail.filter((m) => m.to === to && subject.test(m.subject));
    const token = mails.length > seen ? /token=([\w-]{43})/.exec(mails[mails.length - 1]!.text)?.[1] : undefined;
    if (token) return token;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`no new "${subject}" email for ${to}`);
}
const login = (email: string, password: string) => api("POST", "/auth/login", { body: { email, password }, headers: { "user-agent": "itest-agent" } });

describe("Account security", () => {
  before(startServer);
  after(async () => {
    await closeQueues(); // /metrics opens the email queue's Redis connection
    await stopServer();
  });

  it("verifies email addresses with single-use links", async () => {
    const u = await registerUser(uniqueEmail(), { confirmed: false });
    assert.equal(expectOk(await api("GET", "/auth/me", { token: u.token })).emailVerified, false);
    const token = await linkTokenFor(u.email, /Confirm/);
    expectOk(await api("POST", "/auth/verify-email", { body: { token } }));
    assert.equal(expectOk(await api("GET", "/auth/me", { token: u.token })).emailVerified, true);
    assert.equal((await api("POST", "/auth/verify-email", { body: { token } })).status, 400); // used
    assert.deepEqual(expectOk(await api("POST", "/auth/verify-email/request", { token: u.token }), 202), { alreadyVerified: true });
    assert.equal((await api("POST", "/auth/verify-email", { body: { token: "x".repeat(43) } })).status, 400);
  });

  it("gives school access only to accounts whose email is confirmed", async () => {
    const { admin, schoolId } = await createSchool();
    // Anyone can register an address they don't own; adding it to a school must wait for the inbox owner.
    const invitee = await registerUser(uniqueEmail("teacher"), { confirmed: false });
    const add = () => api("POST", "/members", { token: admin.token, school: schoolId, body: { email: invitee.email, roleName: "TEACHER" } });
    const refused = await add();
    assert.deepEqual([refused.status, refused.body.error.code], [409, "EMAIL_NOT_VERIFIED"]);
    expectOk(await api("POST", "/auth/verify-email", { body: { token: await linkTokenFor(invitee.email, /Confirm/) } }));
    expectOk(await add(), 201);
  });

  it("resets passwords without revealing who has an account, and signs out everywhere", async () => {
    const u = await registerUser(uniqueEmail(), { confirmed: false });
    const ghost = uniqueEmail("nobody");
    const known = await api("POST", "/auth/password-reset/request", { body: { email: u.email } });
    const unknown = await api("POST", "/auth/password-reset/request", { body: { email: ghost } });
    assert.deepEqual([known.status, known.body], [unknown.status, unknown.body]);
    assert.equal(known.status, 202);
    const first = await linkTokenFor(u.email, /Reset/);
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(!unsentMail.some((m) => m.to === ghost), "nothing is sent to an unknown address");

    // Only the newest link works.
    expectOk(await api("POST", "/auth/password-reset/request", { body: { email: u.email } }), 202);
    const second = await linkTokenFor(u.email, /Reset/, 1);
    assert.notEqual(second, first);
    assert.equal((await api("POST", "/auth/password-reset", { body: { token: first, newPassword: "BrandNewPass1!" } })).status, 400);

    expectOk(await api("POST", "/auth/password-reset", { body: { token: second, newPassword: "BrandNewPass1!" } }));
    assert.equal((await api("POST", "/auth/password-reset", { body: { token: second, newPassword: "Another12345!" } })).status, 400); // single use
    assert.equal((await login(u.email, "Password123!")).status, 401);
    expectOk(await login(u.email, "BrandNewPass1!"));
    assert.equal((await api("POST", "/auth/refresh", { headers: { cookie: u.cookie } })).status, 401); // old sessions revoked
    const me = await prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    assert.ok(me.emailVerifiedAt, "a reset proves the inbox, so the email counts as verified");

    // Expired links are refused.
    expectOk(await api("POST", "/auth/password-reset/request", { body: { email: u.email } }), 202);
    const third = await linkTokenFor(u.email, /Reset/, 2);
    await prisma.authToken.updateMany({ where: { userId: me.id, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await api("POST", "/auth/password-reset", { body: { token: third, newPassword: "Another12345!" } })).status, 400);
  });

  it("locks an account after repeated failures from anywhere, the same way for unknown emails", async () => {
    const u = await registerUser();
    for (let i = 0; i < 10; i++) assert.equal((await login(u.email, `wrong-${i}`)).status, 401);
    const locked = await login(u.email, "Password123!"); // even the right password
    assert.deepEqual([locked.status, locked.body.error.code], [429, "ACCOUNT_LOCKED"]);
    // A password reset, as the lockout message suggests, lifts it at once.
    expectOk(await api("POST", "/auth/password-reset/request", { body: { email: u.email } }), 202);
    expectOk(await api("POST", "/auth/password-reset", { body: { token: await linkTokenFor(u.email, /Reset/), newPassword: "Unlocked12345!" } }));
    expectOk(await login(u.email, "Unlocked12345!"));

    const ghost = uniqueEmail("ghost");
    for (let i = 0; i < 10; i++) assert.equal((await login(ghost, "whatever")).status, 401);
    assert.equal((await login(ghost, "whatever")).status, 429); // no hint that this email has no account

    // History shows the user's own attempts, newest first, with where they came from.
    const other = await registerUser();
    expectOk(await login(other.email, "Password123!"));
    assert.equal((await login(other.email, "nope")).status, 401);
    const history = expectOk(await api("GET", "/auth/login-history", { token: other.token }));
    assert.deepEqual(history.slice(0, 2).map((h: any) => [h.success, h.reason, h.userAgent]), [[false, "bad_password", "itest-agent"], [true, null, "itest-agent"]]);
    assert.ok(history[0].ipAddress);
  });

  it("reports readiness of every dependency, and metrics only to the token holder", async () => {
    assert.deepEqual(expectOk(await api("GET", "/health")), { status: "ok", db: "up", redis: "up", storage: "up" });
    // Root-level probes for load balancers and orchestrators, outside the /api rate limiter.
    const ready = await fetch(`${origin()}/ready`);
    assert.equal(ready.status, 200);
    assert.equal(((await ready.json()) as { data: { status: string } }).data.status, "ok");
    assert.equal(ready.headers.get("ratelimit-policy") ?? ready.headers.get("ratelimit"), null, "probes are never rate limited");
    for (const path of ["/health", "/healthz"]) assert.deepEqual(await (await fetch(`${origin()}${path}`)).json(), { ok: true });
    // METRICS_TOKEN is set for tests in setup.ts.
    assert.equal((await api("GET", "/metrics")).status, 404);
    assert.equal((await api("GET", "/metrics", { headers: { authorization: "Bearer wrong-token-wrong-token-xx" } })).status, 404);
    const m = await api("GET", "/metrics", { headers: { authorization: `Bearer ${process.env.METRICS_TOKEN}` } });
    assert.equal(m.status, 200);
    assert.match(m.body, /^school_outbox_pending \d+$/m);
    assert.match(m.body, /^school_email_queue_jobs\{state="failed"\} \d+$/m);
    assert.match(m.body, /# TYPE school_outbox_dead_letters gauge/);
  });

  it("keeps rate-limit counters in Redis so every instance shares them", async () => {
    const res = await api("GET", "/health");
    assert.ok(res.headers.get("ratelimit-policy") ?? res.headers.get("ratelimit"), "rate-limit headers present");
    assert.ok((await limiterRedis().keys("test:rl:api:*")).length > 0);
  });
});
