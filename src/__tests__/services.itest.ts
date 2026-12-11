/**
 * School services that used to be browser-only previews: library, transport, message templates,
 * family messages, and platform plans with per-school modules.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, registerUser, startServer, stopServer, uniqueEmail, schoolDay } from "./helpers.js";
import { prisma } from "../lib/prisma.js";
import { seedSuperAdmin } from "../seeding/rbac.seeding.js";
import { drainOutbox } from "../worker/outbox.js";
import { closeQueues } from "../lib/queue.js";

const today = schoolDay();
const y = new Date().getUTCFullYear();

/** A school with a current year, two sections, a teacher of section A, and a student with a linked parent in each. */
async function setup() {
  const { admin, schoolId } = await createSchool("Services");
  const A = { token: admin.token, school: schoolId };
  const post = async (path: string, body: unknown, who = A) => expectOk(await api("POST", path, { ...who, body }), 201);
  const year = await post("/academic/years", { name: `${y}`, startDate: `${y}-01-01`, endDate: `${y}-12-31`, isCurrent: true });
  const grade = await post("/academic/grades", { name: "Grade 5", level: 5 });
  const tUser = await registerUser(uniqueEmail("teacher"));
  const teacher = await post("/teachers", { email: tUser.email });
  const secA = await post("/academic/sections", { gradeId: grade.id, academicYearId: year.id, name: "A", classTeacherId: teacher.id });
  const secB = await post("/academic/sections", { gradeId: grade.id, academicYearId: year.id, name: "B" });
  const family = async (first: string, sectionId: string) => {
    const parent = await registerUser(uniqueEmail(`parent.${first}`));
    const st = await post("/students", {
      firstName: first,
      lastName: "Rai",
      enrollment: { sectionId },
      guardians: [{ relationship: "Mother", isPrimary: true, guardian: { firstName: "Maya", lastName: first, email: parent.email } }],
    });
    const guardianId = st.guardians[0].guardian.id as string;
    expectOk(await api("POST", `/guardians/${guardianId}/link-user`, { ...A, body: { email: parent.email } }));
    return { student: st, guardianId, parent: { token: parent.token, school: schoolId, id: parent.id } };
  };
  const asha = await family("Asha", secA.id);
  const bina = await family("Bina", secB.id);
  return { A, T: { token: tUser.token, school: schoolId }, schoolId, post, secA, asha, bina, tUserId: tUser.id };
}

describe("School services", () => {
  before(startServer);
  after(async () => {
    await closeQueues();
    await stopServer();
  });

  it("library: lends only what is on the shelf, keeps loan history, never double-returns", async () => {
    const s = await setup();
    const book = await s.post("/library/books", { title: "Muna Madan", author: "Laxmi Prasad Devkota", isbn: "978-99933-1-457-8", copies: 1 });
    assert.equal(book.isbn, "9789993314578");
    assert.equal((await api("POST", "/library/books", { ...s.A, body: { title: "Copy", author: "X", isbn: "9789993314578", copies: 1 } })).status, 409);

    // Two librarians lend the last copy at once: exactly one wins.
    const lend = (studentId: string) => api("POST", "/library/loans", { ...s.A, body: { bookId: book.id, studentId } });
    const race = await Promise.all([lend(s.asha.student.id), lend(s.bina.student.id)]);
    assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
    const loan = race.find((r) => r.status === 201)!.body.data;
    assert.equal(expectOk(await api("GET", "/library/books", s.A))[0].available, 0);

    assert.equal((await api("PATCH", `/library/books/${book.id}`, { ...s.A, body: { copies: 0 } })).status, 400, "validation: at least one copy");
    expectOk(await api("PATCH", `/library/books/${book.id}`, { ...s.A, body: { copies: 3 } }));
    expectOk(await api("POST", `/library/loans/${loan.id}/return`, s.A));
    assert.equal((await api("POST", `/library/loans/${loan.id}/return`, s.A)).status, 409);
    assert.equal((await api("DELETE", `/library/books/${book.id}`, s.A)).status, 409, "lent books stay for the history");
    assert.deepEqual(expectOk(await api("GET", "/library/summary", s.A)), { titles: 1, copies: 3, onLoan: 0, overdue: 0, returned: 1, loanDays: 14 });

    // Teachers don't manage the library by default.
    assert.equal((await api("POST", "/library/books", { ...s.T, body: { title: "X", author: "Y", copies: 1 } })).status, 403);
  });

  it("transport: never overbooks a bus, one route per student, stops in use stay", async () => {
    const s = await setup();
    const route = await s.post("/transport/routes", {
      name: "Route 1 · Baneshwor",
      vehicleNumber: "Ba 2 Kha 4521",
      capacity: 1,
      driverName: "Hari Thapa",
      driverPhone: "+977 9841000101",
      stops: [
        { name: "Tinkune", time: "07:30" },
        { name: "Old Baneshwor chowk", time: "07:10" },
      ],
    });
    assert.deepEqual(route.stops.map((x: { name: string }) => x.name), ["Old Baneshwor chowk", "Tinkune"], "stops read in time order");
    const stop = route.stops[0].id;
    const seat = (studentId: string) => api("POST", `/transport/routes/${route.id}/riders`, { ...s.A, body: { studentId, stopId: stop } });
    const race = await Promise.all([seat(s.asha.student.id), seat(s.bina.student.id)]);
    assert.deepEqual(race.map((r) => r.status).sort(), [201, 409], "one seat, two students: one of them");

    const other = await s.post("/transport/routes", { name: "Route 2", vehicleNumber: "Ba 3 Kha 1187", capacity: 10, driverName: "B", stops: [{ name: "Kalanki", time: "07:00" }] });
    const seated = race.find((r) => r.status === 201)!.body.data.riders[0];
    const twice = await api("POST", `/transport/routes/${other.id}/riders`, { ...s.A, body: { studentId: seated.student.id, stopId: other.stops[0].id } });
    assert.equal(twice.status, 409);
    assert.match(twice.body.error.message, /already rides/);

    assert.equal((await api("DELETE", `/transport/routes/${route.id}/stops/${stop}`, s.A)).status, 409);
    assert.equal((await api("PATCH", `/transport/routes/${route.id}`, { ...s.A, body: { capacity: 1 } })).status, 200);
    assert.equal((await api("DELETE", `/transport/routes/${route.id}`, s.A)).status, 409);
    expectOk(await api("DELETE", `/transport/riders/${seated.id}`, s.A));
    assert.equal((await api("DELETE", `/transport/routes/${route.id}`, s.A)).status, 204);
  });

  it("templates: a school's wording reaches families; placeholders it can't fill are refused", async () => {
    const s = await setup();
    const list = expectOk(await api("GET", "/templates", s.A));
    const absence = list.templates.find((t: { key: string }) => t.key === "absence");
    assert.equal(absence.custom, false);

    const bad = await api("PUT", "/templates/absence", { ...s.A, body: { body: "{student_name} owes {amount}" } });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error.message, /\{amount\}/);
    assert.equal((await api("PUT", "/templates/absence", { ...s.T, body: { body: "x" } })).status, 403);
    expectOk(await api("PUT", "/templates/absence", { ...s.A, body: { body: "Namaste {guardian_name}, {student_name} ({class}) is absent today at {school}." } }));

    // A teacher submits a register with Asha absent: her mother gets the school's own wording.
    const url = `/attendance/sections/${s.secA.id}/${today}`;
    expectOk(await api("PUT", url, { ...s.T, body: { records: [{ studentId: s.asha.student.id, status: "ABSENT" }], submit: true } }));
    await drainOutbox();
    const inbox = expectOk(await api("GET", "/notifications", s.asha.parent));
    assert.equal(inbox[0].body, "Namaste Maya Asha, Asha Rai (Grade 5 – A) is absent today at Services.");

    const reset = expectOk(await api("DELETE", "/templates/absence", s.A));
    assert.deepEqual([reset.custom, reset.body], [false, absence.body]);
  });

  it("messages: teachers reach the families of their own classes; families see only their own", async () => {
    const s = await setup();
    // The teacher of section A writes to Asha's mother.
    const thread = expectOk(await api("POST", "/messages/threads", { ...s.T, body: { studentId: s.asha.student.id, guardianId: s.asha.guardianId, body: "Asha did well in the maths test." } }), 201);
    assert.equal(thread.side, "school");
    // Not Bina: she isn't in a section this teacher teaches (404, no hint the child exists).
    assert.equal((await api("POST", "/messages/threads", { ...s.T, body: { studentId: s.bina.student.id, guardianId: s.bina.guardianId, body: "Hi" } })).status, 404);

    // Asha's mother sees it unread, reads it and replies; Bina's mother sees nothing.
    const parentList = await api("GET", "/messages/threads", s.asha.parent);
    assert.deepEqual([parentList.body.data.length, parentList.body.meta.unread], [1, 1]);
    assert.equal(expectOk(await api("GET", "/messages/threads", s.bina.parent)).length, 0);
    assert.equal((await api("GET", `/messages/threads/${thread.id}`, s.bina.parent)).status, 404);
    await api("POST", `/messages/threads/${thread.id}/read`, s.asha.parent);
    const replied = expectOk(await api("POST", `/messages/threads/${thread.id}/messages`, { ...s.asha.parent, body: { body: "Thank you, sir" } }), 201);
    assert.deepEqual(replied.messages.map((m: { mine: boolean; fromFamily: boolean }) => [m.mine, m.fromFamily]), [[false, false], [true, true]]);

    // A family can only start a conversation about their own child.
    assert.equal((await api("POST", "/messages/threads", { ...s.asha.parent, body: { studentId: s.bina.student.id, body: "Hi" } })).status, 404);

    // Each side hears about the other's message; the admin sees every conversation.
    await drainOutbox();
    assert.ok(expectOk(await api("GET", "/notifications", s.asha.parent)).some((n: { type: string }) => n.type === "message.sent"));
    assert.ok(expectOk(await api("GET", "/notifications", s.T)).some((n: { type: string; title: string }) => n.type === "message.sent" && n.title === "Message from Maya Asha"));
    assert.equal(expectOk(await api("GET", "/messages/threads", s.A)).length, 1);

    // The class teacher writes to every family in their class at once; each lands in that family's own conversation.
    const sent = expectOk(await api("POST", "/messages/broadcast", { ...s.T, body: { sectionId: s.secA.id, body: "Sports day is Friday." } }), 201);
    assert.deepEqual(sent, { sent: 1, skipped: 0 });
    assert.equal(expectOk(await api("GET", "/messages/threads", s.asha.parent)).length, 1, "same conversation, not a new one");
    assert.equal(expectOk(await api("GET", "/messages/threads", s.bina.parent)).length, 0);
    const secB = (await api("GET", "/academic/sections", s.A)).body.data.find((x: { name: string }) => x.name === "B");
    assert.equal((await api("POST", "/messages/broadcast", { ...s.T, body: { sectionId: secB.id, body: "Hi" } })).status, 403, "not their class");

    // A guardian with only a phone number can't receive a message, so the school can't start one.
    const phoneOnly = expectOk(await api("POST", "/students", { ...s.A, body: { firstName: "Dawa", lastName: "Rai", guardians: [{ relationship: "Father", isPrimary: true, guardian: { firstName: "Pema", lastName: "Rai", phone: "+977 9800000001" } }] } }), 201);
    const unreachable = await api("POST", "/messages/threads", { ...s.A, body: { studentId: phoneOnly.id, guardianId: phoneOnly.guardians[0].guardian.id, body: "Hello" } });
    assert.equal(unreachable.status, 400);
  });

  it("plans: a super admin's modules switch features on and off for the whole school", async () => {
    const s = await setup();
    // No plan yet: every module is on.
    const me = expectOk(await api("GET", "/auth/me", s.A));
    assert.ok(me.roles[0].schoolModules.includes("library"));
    expectOk(await api("GET", "/library/books", s.A));

    const op = await registerUser();
    await seedSuperAdmin();
    const role = await prisma.role.findFirstOrThrow({ where: { schoolId: null, name: "SUPER_ADMIN" } });
    await prisma.userRole.create({ data: { userId: op.id, roleId: role.id, schoolId: null } });
    const P = { token: op.token };
    const plans = expectOk(await api("GET", "/platform/plans", P));
    assert.ok(plans.modules.some((m: { id: string; core: boolean }) => m.id === "attendance" && m.core));

    const after = expectOk(await api("PUT", `/platform/schools/${s.schoolId}/subscription`, { ...P, body: { plan: "standard", modules: ["exams", "fees"] } }));
    assert.deepEqual(after.subscription.modules, ["attendance", "students", "exams", "fees"], "core modules are always on");
    const off = await api("GET", "/library/books", s.A);
    assert.deepEqual([off.status, off.body.error.code], [403, "MODULE_DISABLED"]);
    assert.equal((await api("GET", "/assignments", s.T)).status, 403, "homework is off too");
    expectOk(await api("GET", "/exams", s.A));
    assert.equal(expectOk(await api("GET", "/platform/overview", P)).billing.mrr, 500_000);
    assert.equal((await api("PUT", `/platform/schools/${s.schoolId}/subscription`, { ...s.A, body: { plan: "premium", modules: [] } })).status, 404, "school admins can't set their own plan");
  });
});
