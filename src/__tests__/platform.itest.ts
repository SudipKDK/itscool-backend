/**
 * Super admin platform: cross-school overview, admin management, suspension.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, registerUser, startServer, stopServer } from "./helpers.js";
import { prisma } from "../lib/prisma.js";
import { seedSuperAdmin } from "../seeding/rbac.seeding.js";

/** What `npm run super-admin -- grant <email>` does. */
async function grantSuperAdmin(userId: string) {
  await seedSuperAdmin();
  const role = await prisma.role.findFirstOrThrow({ where: { schoolId: null, name: "SUPER_ADMIN" } });
  await prisma.userRole.create({ data: { userId, roleId: role.id, schoolId: null } });
}

describe("Platform (super admin)", () => {
  before(startServer);
  after(stopServer);

  it("lets only super admins see every school, manage admins and suspend schools", async () => {
    const north = await createSchool("North School");
    const south = await createSchool("South School");
    const N = { token: north.admin.token, school: north.schoolId };
    const S = { token: south.admin.token, school: south.schoolId };
    expectOk(await api("POST", "/students", { ...N, body: { firstName: "Asha", lastName: "Rai" } }), 201);

    const op = await registerUser();
    const P = { token: op.token };
    // Hidden from everyone else, school admins included.
    assert.equal((await api("GET", "/platform/overview", { token: north.admin.token })).status, 404);
    assert.equal((await api("GET", "/platform/overview", P)).status, 404);
    await grantSuperAdmin(op.id);
    assert.ok(expectOk(await api("GET", "/auth/me", P)).roles.some((r: any) => r.role === "SUPER_ADMIN" && r.schoolId === null));

    const o = expectOk(await api("GET", "/platform/overview", P));
    assert.deepEqual(o.schools, { total: 2, active: 2, suspended: 0, newLast30Days: 2 });
    assert.equal(o.activeStudents, 1);

    const list = expectOk(await api("GET", "/platform/schools", P));
    const n = list.find((s: any) => s.id === north.schoolId);
    assert.deepEqual([n.name, n.status, n.students, n.admins.map((a: any) => a.email)], ["North School", "ACTIVE", 1, [north.admin.email]]);
    assert.ok(n.lastActivityAt);
    assert.equal(expectOk(await api("GET", "/platform/schools?search=south", P)).length, 1);

    // Admin management, with the school's own last-admin rule.
    const helper = await registerUser();
    const added = expectOk(await api("POST", `/platform/schools/${north.schoolId}/admins`, { ...P, body: { email: helper.email } }), 201);
    assert.deepEqual(added.admins.map((a: any) => a.email).sort(), [north.admin.email, helper.email].sort());
    expectOk(await api("GET", "/schools/current", { token: helper.token, school: north.schoolId }));
    assert.equal((await api("POST", `/platform/schools/${north.schoolId}/admins`, { ...P, body: { email: "nobody@example.test" } })).status, 404);
    expectOk(await api("DELETE", `/platform/schools/${north.schoolId}/admins/${helper.id}`, P));
    assert.equal((await api("DELETE", `/platform/schools/${north.schoolId}/admins/${north.admin.id}`, P)).status, 409); // last admin

    // Suspension cuts every member off from that school only, and says why.
    assert.equal((await api("POST", `/platform/schools/${north.schoolId}/suspend`, { ...P, body: { reason: "x" } })).status, 400);
    const suspended = expectOk(await api("POST", `/platform/schools/${north.schoolId}/suspend`, { ...P, body: { reason: "Unpaid subscription" } }));
    assert.deepEqual([suspended.status, suspended.suspendedReason], ["SUSPENDED", "Unpaid subscription"]);
    assert.equal((await api("POST", `/platform/schools/${north.schoolId}/suspend`, { ...P, body: { reason: "again" } })).status, 409);
    const blocked = await api("GET", "/students", N);
    assert.deepEqual([blocked.status, blocked.body.error.code], [403, "SCHOOL_SUSPENDED"]);
    assert.equal(expectOk(await api("GET", "/auth/me", { token: north.admin.token })).roles.find((r: any) => r.schoolId === north.schoolId).schoolSuspended, true);
    expectOk(await api("GET", "/students", S)); // the other school is unaffected
    assert.equal(expectOk(await api("GET", "/platform/overview", P)).schools.suspended, 1);
    assert.equal(expectOk(await api("GET", "/platform/schools?status=SUSPENDED", P)).length, 1);

    expectOk(await api("POST", `/platform/schools/${north.schoolId}/restore`, P));
    expectOk(await api("GET", "/students", N));

    // Every platform action is on the school's audit trail, attributed to the operator.
    const detail = expectOk(await api("GET", `/platform/schools/${north.schoolId}`, P));
    const actions = detail.recentActivity.map((a: any) => `${a.action}:${a.actor?.email}`);
    assert.ok(actions.includes(`platform.school_suspend:${op.email}`) && actions.includes(`platform.school_restore:${op.email}`));

    // Onboarding: the named user becomes the first admin; the super admin is not a member.
    const principal = await registerUser();
    assert.equal((await api("POST", "/platform/schools", { ...P, body: { name: "East School", adminEmail: "nobody@example.test" } })).status, 404);
    assert.equal((await api("POST", "/platform/schools", { token: north.admin.token, body: { name: "X", adminEmail: principal.email } })).status, 404);
    const east = expectOk(await api("POST", "/platform/schools", { ...P, body: { name: "East School", brandColor: "#1D4ED8", adminEmail: principal.email.toUpperCase() } }), 201);
    assert.deepEqual(east.admins.map((a: any) => a.email), [principal.email]);
    const roles = expectOk(await api("GET", "/auth/me", { token: principal.token })).roles;
    assert.ok(roles.some((r: any) => r.schoolId === east.id && r.role === "SCHOOL_ADMIN" && r.schoolBrandColor === "#1d4ed8"));
    assert.ok(!expectOk(await api("GET", "/auth/me", P)).roles.some((r: any) => r.schoolId === east.id));
  });

  it("enforces the plan's limit on active students", async () => {
    const s = await createSchool("Capped School");
    const A = { token: s.admin.token, school: s.schoolId };
    await prisma.schoolSubscription.create({ data: { schoolId: s.schoolId, plan: "starter", modules: [] } }); // starter: 150
    await prisma.student.createMany({ data: Array.from({ length: 149 }, (_, i) => ({ schoolId: s.schoolId, firstName: "S", lastName: String(i) })) });

    const last = expectOk(await api("POST", "/students", { ...A, body: { firstName: "Last", lastName: "Place" } }), 201);
    const over = await api("POST", "/students", { ...A, body: { firstName: "One", lastName: "Too many" } });
    assert.deepEqual([over.status, over.body.error.code], [403, "PLAN_LIMIT"]);

    // Students who left don't count, and bringing one back is checked like a new admission.
    expectOk(await api("PATCH", `/students/${last.id}`, { ...A, body: { status: "WITHDRAWN" } }));
    expectOk(await api("POST", "/students", { ...A, body: { firstName: "Next", lastName: "In" } }), 201);
    const back = await api("PATCH", `/students/${last.id}`, { ...A, body: { status: "ACTIVE" } });
    assert.deepEqual([back.status, back.body.error.code], [403, "PLAN_LIMIT"]);
  });
});
