import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, registerUser, startServer, stopServer, uniqueEmail } from "./helpers.js";
import { prisma } from "../lib/prisma.js";

const refreshCookie = (setCookie: string) => /refreshToken=([^;]+)/.exec(setCookie)?.[1] ?? "";

describe("Security", () => {
  before(startServer);
  after(stopServer);

  describe("tenant isolation", () => {
    it("school A cannot read, modify or link to school B's data", async () => {
      const a = await createSchool("School A");
      const b = await createSchool("School B");
      const A = { token: a.admin.token, school: a.schoolId };
      const B = { token: b.admin.token, school: b.schoolId };

      const bStudent = expectOk(await api("POST", "/students", { ...B, body: { firstName: "Bee", lastName: "Only" } }), 201);
      const bGrade = expectOk(await api("POST", "/academic/grades", { ...B, body: { name: "Grade 1", level: 1 } }), 201);
      const bYear = expectOk(
        await api("POST", "/academic/years", { ...B, body: { name: "Y", startDate: "2026-01-01", endDate: "2026-12-31" } }),
        201
      );

      // Using A's own token+school, B's ids are invisible
      assert.equal((await api("GET", `/students/${bStudent.id}`, A)).status, 404);
      assert.equal((await api("PATCH", `/students/${bStudent.id}`, { ...A, body: { firstName: "Hacked" } })).status, 404);
      assert.equal((await api("DELETE", `/academic/grades/${bGrade.id}`, A)).status, 404);
      const aList = expectOk(await api("GET", "/students", A));
      assert.equal(aList.length, 0);

      // A cannot attach B's grade/year to its own section
      const res = await api("POST", "/academic/sections", {
        ...A,
        body: { gradeId: bGrade.id, academicYearId: bYear.id, name: "A" },
      });
      assert.equal(res.status, 404);

      // A's admin pointing x-school-id at B gets 403, not B's data
      assert.equal((await api("GET", "/students", { token: a.admin.token, school: b.schoolId })).status, 403);

      // B's record untouched
      assert.equal((await prisma.student.findUnique({ where: { id: bStudent.id } }))!.firstName, "Bee");
    });

    it("strips unknown fields so a client cannot move a record into another school", async () => {
      const a = await createSchool("Mass A");
      const b = await createSchool("Mass B");
      const A = { token: a.admin.token, school: a.schoolId };
      const s = expectOk(await api("POST", "/students", { ...A, body: { firstName: "Mo", lastName: "Ve" } }), 201);

      expectOk(await api("PATCH", `/students/${s.id}`, { ...A, body: { firstName: "Mo2", schoolId: b.schoolId, id: "x" } }));
      const row = await prisma.student.findUnique({ where: { id: s.id } });
      assert.equal(row!.schoolId, a.schoolId);
      assert.equal(row!.firstName, "Mo2");
    });

    it("rejects malformed tenant headers and ids", async () => {
      const a = await createSchool("Hdr");
      assert.equal((await api("GET", "/students", { token: a.admin.token })).status, 400);
      assert.equal((await api("GET", "/students", { token: a.admin.token, school: "'; DROP TABLE" })).status, 400);
      const bad = await api("GET", "/students/not-an-id", { token: a.admin.token, school: a.schoolId });
      assert.equal(bad.status, 400);
      assert.equal(bad.body.error.code, "VALIDATION_ERROR");
    });
  });

  describe("authentication", () => {
    it("normalizes emails and rejects duplicates with 409", async () => {
      const email = uniqueEmail("Case");
      const reg = await api("POST", "/auth/register", { body: { email: `  ${email.toUpperCase()} `, password: "Password123!" } });
      assert.equal(expectOk(reg, 201).user.email, email.toLowerCase());
      const dup = await api("POST", "/auth/register", { body: { email, password: "Password123!" } });
      assert.equal(dup.status, 409);
      expectOk(await api("POST", "/auth/login", { body: { email: email.toUpperCase(), password: "Password123!" } }));
    });

    it("gives the same error for unknown email and wrong password", async () => {
      const u = await registerUser();
      const wrong = await api("POST", "/auth/login", { body: { email: u.email, password: "nope-nope" } });
      const unknown = await api("POST", "/auth/login", { body: { email: uniqueEmail("ghost"), password: "nope-nope" } });
      assert.equal(wrong.status, 401);
      assert.deepEqual(wrong.body, unknown.body);
    });

    it("sets an httpOnly, path-scoped refresh cookie and stores only its hash", async () => {
      const u = await registerUser();
      assert.match(u.cookie, /HttpOnly/i);
      assert.match(u.cookie, /Path=\/api\/v1\/auth/);
      assert.match(u.cookie, /SameSite=Strict/i);
      const raw = decodeURIComponent(refreshCookie(u.cookie));
      const rows = await prisma.refreshToken.findMany({ where: { userId: u.id } });
      assert.equal(rows.length, 1);
      assert.notEqual(rows[0]!.token, raw, "raw token must not be stored");
    });

    it("rotates refresh tokens and revokes all sessions when an old one is replayed", async () => {
      const u = await registerUser();
      const first = decodeURIComponent(refreshCookie(u.cookie));

      const r1 = await api("POST", "/auth/refresh", { body: { refreshToken: first } });
      expectOk(r1);
      const second = decodeURIComponent(refreshCookie(r1.headers.get("set-cookie") ?? ""));
      assert.ok(second && second !== first);

      // Immediate replay (another tab racing): rejected, but the new session survives
      assert.equal((await api("POST", "/auth/refresh", { body: { refreshToken: first } })).status, 401);
      const r2 = await api("POST", "/auth/refresh", { body: { refreshToken: second } });
      expectOk(r2);
      const third = decodeURIComponent(refreshCookie(r2.headers.get("set-cookie") ?? ""));

      // Replay well after rotation = stolen token: rejected and every session is revoked
      await prisma.refreshToken.updateMany({ where: { userId: u.id, revokedAt: { not: null } }, data: { revokedAt: new Date(Date.now() - 60_000) } });
      assert.equal((await api("POST", "/auth/refresh", { body: { refreshToken: first } })).status, 401);
      assert.equal((await api("POST", "/auth/refresh", { body: { refreshToken: third } })).status, 401);
    });

    it("concurrent refreshes with the same token yield exactly one success, never a 500", async () => {
      const u = await registerUser();
      const token = decodeURIComponent(refreshCookie(u.cookie));
      const results = await Promise.all(
        Array.from({ length: 5 }, () => api("POST", "/auth/refresh", { body: { refreshToken: token } }))
      );
      const statuses = results.map((r) => r.status).sort();
      assert.equal(statuses.filter((s) => s === 200).length, 1, `statuses: ${statuses}`);
      assert.ok(statuses.every((s) => s === 200 || s === 401), `statuses: ${statuses}`);
    });

    it("change-password revokes refresh tokens and requires the current password", async () => {
      const u = await registerUser();
      const token = decodeURIComponent(refreshCookie(u.cookie));
      assert.equal(
        (await api("POST", "/auth/change-password", { token: u.token, body: { currentPassword: "bad", newPassword: "NewPassword123!" } })).status,
        401
      );
      expectOk(
        await api("POST", "/auth/change-password", {
          token: u.token,
          body: { currentPassword: "Password123!", newPassword: "NewPassword123!" },
        })
      );
      assert.equal((await api("POST", "/auth/refresh", { body: { refreshToken: token } })).status, 401);
      expectOk(await api("POST", "/auth/login", { body: { email: u.email, password: "NewPassword123!" } }));
    });

    it("rejects tampered, missing and alg=none access tokens", async () => {
      const u = await registerUser();
      const [h, p] = u.token.split(".");
      const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString("base64url")}.${p}.`;
      for (const token of [`${h}.${p}.AAAA`, none, "garbage"]) {
        assert.equal((await api("GET", "/auth/me", { token })).status, 401);
      }
      assert.equal((await api("GET", "/auth/me")).status, 401);
    });
  });

  describe("authorization", () => {
    it("enforces permissions per role within a school", async () => {
      const { admin, schoolId } = await createSchool("RBAC");
      const guardianUser = await registerUser();
      const A = { token: admin.token, school: schoolId };
      // Family roles come with a record: Members refuses a bare Guardian role; linking the guardian grants it.
      assert.equal((await api("POST", "/members", { ...A, body: { email: guardianUser.email, roleName: "guardian" } })).status, 400);
      const guardian = expectOk(await api("POST", "/guardians", { ...A, body: { firstName: "Gita", lastName: "Rai" } }), 201);
      expectOk(await api("POST", `/guardians/${guardian.id}/link-user`, { ...A, body: { email: guardianUser.email } }));
      const G = { token: guardianUser.token, school: schoolId };
      assert.equal((await api("POST", "/academic/grades", { ...G, body: { name: "G", level: 1 } })).status, 403);
      assert.equal((await api("GET", "/audit-logs", G)).status, 403);
      expectOk(await api("GET", "/schools/current", G));
    });

    it("deactivating a teacher revokes their access; reactivating restores it", async () => {
      const { admin, schoolId } = await createSchool("Deact");
      const A = { token: admin.token, school: schoolId };
      const tUser = await registerUser();
      const teacher = expectOk(await api("POST", "/teachers", { ...A, body: { email: tUser.email } }), 201);
      const T = { token: tUser.token, school: schoolId };
      expectOk(await api("GET", "/students", T));

      expectOk(await api("PATCH", `/teachers/${teacher.id}`, { ...A, body: { isActive: false } }));
      assert.equal((await api("GET", "/students", T)).status, 403);

      expectOk(await api("PATCH", `/teachers/${teacher.id}`, { ...A, body: { isActive: true } }));
      expectOk(await api("GET", "/students", T));
    });

    it("cannot remove the last school admin", async () => {
      const { admin, schoolId } = await createSchool("Admins");
      const res = await api("DELETE", `/members/${admin.id}/roles/SCHOOL_ADMIN`, { token: admin.token, school: schoolId });
      assert.equal(res.status, 409);
    });
  });

  describe("error contract", () => {
    it("uses a consistent JSON error envelope and never leaks internals", async () => {
      const notFound = await api("GET", "/nope");
      assert.equal(notFound.status, 404);
      assert.equal(notFound.body.success, false);

      const invalid = await api("POST", "/auth/register", { body: { email: "x", password: "1" } });
      assert.equal(invalid.status, 400);
      assert.equal(invalid.body.error.code, "VALIDATION_ERROR");
      assert.match(invalid.body.error.message, /email/);
    });

    it("returns 400 (not 500) for malformed JSON and echoes a request id", async () => {
      const r = await api("POST", "/auth/login", { headers: { "content-type": "application/json" }, rawBody: "{bad json" });
      assert.equal(r.status, 400);
      assert.equal(r.body.success, false);
      assert.ok(r.headers.get("x-request-id"));
    });

    it("reports readiness with a DB check", async () => {
      assert.equal(expectOk(await api("GET", "/health")).db, "up");
    });
  });
});
