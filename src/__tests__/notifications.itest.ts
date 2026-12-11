/**
 * Milestone 4: marking a student absent notifies the guardian in-app and by email.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { Worker } from "bullmq";
import { api, createSchool, expectOk, registerUser, startServer, stopServer, uniqueEmail, schoolDay } from "./helpers.js";
import { prisma } from "../lib/prisma.js";
import { drainOutbox } from "../worker/outbox.js";
import { deliverEmail } from "../modules/notification/services/notification.service.js";
import { EMAIL_QUEUE, closeQueues, enqueueEmail, redisConnection, type EmailJob } from "../lib/queue.js";
import { env } from "../config/env.js";

const year = new Date().getUTCFullYear();

async function setup() {
  const { admin, schoolId } = await createSchool("Notify");
  const A = { token: admin.token, school: schoolId };
  const post = async (path: string, body: unknown) => expectOk(await api("POST", path, { ...A, body }), 201);
  const y = await post("/academic/years", { name: `${year}`, startDate: `${year - 1}-01-01`, endDate: `${year + 1}-12-31`, isCurrent: true });
  const grade = await post("/academic/grades", { name: "Grade 3", level: 3 });
  const sectionA = await post("/academic/sections", { gradeId: grade.id, academicYearId: y.id, name: "A" });
  const sectionB = await post("/academic/sections", { gradeId: grade.id, academicYearId: y.id, name: "B" });

  const parent = await registerUser(uniqueEmail("parent"));
  const student = await post("/students", {
    firstName: "Tara",
    lastName: "Gurung",
    enrollment: { sectionId: sectionA.id },
    guardians: [{ relationship: "Father", isPrimary: true, guardian: { firstName: "Hari", lastName: "Gurung", email: parent.email } }],
  });
  const guardianId = student.guardians[0].guardian.id;
  return { A, schoolId, sectionA, sectionB, grade, student, guardianId, parent, G: { token: parent.token, school: schoolId } };
}

const mark = (A: { token: string; school: string }, sectionId: string, date: string, studentId: string, status: string) =>
  api("PUT", `/attendance/sections/${sectionId}/${date}`, { ...A, body: { records: [{ studentId, status }], submit: true } });

describe("Notifications and announcements", () => {
  before(startServer);
  after(async () => {
    await closeQueues();
    await stopServer();
  });

  it("absence -> outbox -> guardian notified in-app and by email, exactly once", async () => {
    const s = await setup();

    // Give the guardian portal access (links account + grants GUARDIAN role)
    expectOk(await api("POST", `/guardians/${s.guardianId}/link-user`, { ...s.A, body: { email: s.parent.email } }));
    // Guardians can't see the student list, and can read only their own child's record
    assert.equal((await api("GET", "/students", s.G)).status, 403);
    expectOk(await api("GET", `/students/${s.student.id}`, s.G));
    const otherChild = expectOk(await api("POST", "/students", { ...s.A, body: { firstName: "Other", lastName: "Family" } }), 201);
    assert.equal((await api("GET", `/students/${otherChild.id}`, s.G)).status, 404);

    expectOk(await mark(s.A, s.sectionA.id, schoolDay(0), s.student.id, "ABSENT"));
    // Correct to present and back to absent: still a single notification for that day
    const url = `/attendance/sections/${s.sectionA.id}/${schoolDay(0)}/students/${s.student.id}`;
    expectOk(await api("PATCH", url, { ...s.A, body: { status: "PRESENT", reason: "Arrived late, was here" } }));
    expectOk(await api("PATCH", url, { ...s.A, body: { status: "ABSENT", reason: "Left after first period" } }));

    assert.equal(await drainOutbox(), 3); // submitted + 2x student.absent
    assert.equal(await drainOutbox(), 0);

    const rows = await prisma.notification.findMany({ where: { schoolId: s.schoolId } });
    assert.equal(rows.length, 1, "deduplicated");
    const n = rows[0]!;
    assert.equal(n.emailTo, s.parent.email);
    assert.equal(n.emailStatus, "PENDING");

    // Email delivery (what the BullMQ worker runs); delivering twice is harmless
    await deliverEmail(n.id);
    await deliverEmail(n.id);
    const sent = await prisma.notification.findUniqueOrThrow({ where: { id: n.id } });
    assert.equal(sent.emailStatus, "SENT");
    assert.ok(sent.emailSentAt);

    // In-app inbox for the guardian
    const inbox = await api("GET", "/notifications", s.G);
    const items = expectOk(inbox);
    assert.equal(items.length, 1);
    assert.match(items[0].title, /Tara Gurung was marked absent/);
    assert.equal(inbox.body.meta.unread, 1);
    await api("POST", `/notifications/${items[0].id}/read`, s.G);
    assert.equal((await api("GET", "/notifications?unread=true", s.G)).body.meta.unread, 0);

    // Nobody else can read or mark it
    assert.equal((await api("POST", `/notifications/${items[0].id}/read`, s.A)).status, 404);
    assert.equal(expectOk(await api("GET", "/notifications", s.A)).length, 0);
  });

  it("respects guardian preferences", async () => {
    const s = await setup();
    expectOk(await api("POST", `/guardians/${s.guardianId}/link-user`, { ...s.A, body: { email: s.parent.email } }));
    const prefs = expectOk(await api("PATCH", "/notifications/preferences", { ...s.G, body: { notifyEmail: false } }));
    assert.deepEqual([prefs.notifyEmail, prefs.notifyInApp], [false, true]);

    expectOk(await mark(s.A, s.sectionA.id, schoolDay(1), s.student.id, "ABSENT"));
    await drainOutbox();
    const n = await prisma.notification.findFirstOrThrow({ where: { schoolId: s.schoolId } });
    assert.equal(n.emailTo, null, "no email when the guardian opted out");
    assert.ok(n.userId, "still in-app");

    // Opting out of everything means no notification at all
    expectOk(await api("PATCH", "/notifications/preferences", { ...s.G, body: { notifyInApp: false } }));
    expectOk(await mark(s.A, s.sectionA.id, schoolDay(2), s.student.id, "ABSENT"));
    await drainOutbox();
    assert.equal(await prisma.notification.count({ where: { schoolId: s.schoolId } }), 1);
  });

  it("failed outbox events back off and do not block others; poison events are abandoned", async () => {
    await prisma.outboxEvent.create({ data: { type: "does.not.exist", payload: {} } });
    const s = await setup();
    expectOk(await mark(s.A, s.sectionA.id, schoolDay(3), s.student.id, "ABSENT"));

    await drainOutbox();
    const bad = await prisma.outboxEvent.findFirstOrThrow({ where: { type: "does.not.exist" } });
    assert.equal(bad.attempts, 1);
    assert.equal(bad.processedAt, null);
    assert.ok(bad.availableAt > new Date(), "retry scheduled in the future");
    assert.match(bad.lastError!, /No handler/);
    // The good events behind it were processed
    assert.equal(await prisma.outboxEvent.count({ where: { type: { not: "does.not.exist" }, processedAt: null } }), 0);
    assert.equal(await prisma.notification.count({ where: { schoolId: s.schoolId } }), 1);

    // After max attempts it is set aside
    await prisma.outboxEvent.update({ where: { id: bad.id }, data: { attempts: 7, availableAt: new Date(0) } });
    await drainOutbox();
    const abandoned = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: bad.id } });
    assert.ok(abandoned.processedAt);
    assert.equal(abandoned.attempts, 8);
  });

  it("delivers email through the real queue and worker", async () => {
    const s = await setup();
    expectOk(await mark(s.A, s.sectionA.id, schoolDay(4), s.student.id, "ABSENT"));
    await drainOutbox(); // also enqueues the email job
    const n = await prisma.notification.findFirstOrThrow({ where: { schoolId: s.schoolId } });

    const done = new Promise<void>((resolve, reject) => {
      const worker = new Worker<EmailJob>(
        EMAIL_QUEUE,
        async (job) => {
          if (job.data.notificationId === n.id) {
            const { deliverEmail: deliver } = await import("../modules/notification/services/notification.service.js");
            await deliver(job.data.notificationId);
          }
        },
        { connection: redisConnection(true), prefix: env.QUEUE_PREFIX }
      );
      worker.on("completed", (job) => {
        if (job.data.notificationId === n.id) void worker.close().then(resolve);
      });
      worker.on("failed", (_job, err) => void worker.close().then(() => reject(err)));
    });
    await enqueueEmail(n.id); // same job id: a no-op if the drain already queued it
    await done;
    assert.equal((await prisma.notification.findUniqueOrThrow({ where: { id: n.id } })).emailStatus, "SENT");
  });

  it("absence requests: the family asks, the class teacher answers, the register suggests Excused", async () => {
    const s = await setup();
    expectOk(await api("POST", `/guardians/${s.guardianId}/link-user`, { ...s.A, body: { email: s.parent.email } }));
    const tUser = await registerUser();
    const other = await registerUser();
    const teacher = expectOk(await api("POST", "/teachers", { ...s.A, body: { email: tUser.email } }), 201);
    expectOk(await api("POST", "/teachers", { ...s.A, body: { email: other.email } }), 201);
    expectOk(await api("PATCH", `/academic/sections/${s.sectionA.id}`, { ...s.A, body: { classTeacherId: teacher.id } }));
    const T = { token: tUser.token, school: s.schoolId };
    const O = { token: other.token, school: s.schoolId };
    const day = schoolDay(0);

    const ask = (body: object, who = s.G) => api("POST", "/attendance/absence-requests", { ...who, body: { studentId: s.student.id, fromDate: day, toDate: day, reason: "Fever", ...body } });
    assert.equal((await ask({ toDate: "2000-01-01" })).status, 400, "ends before it starts");
    assert.equal((await ask({}, { token: other.token, school: s.schoolId })).status, 404, "not their child");
    const req = expectOk(await ask({}), 201);
    assert.equal(req.status, "PENDING");

    await drainOutbox();
    const note = expectOk(await api("GET", "/notifications", T)).find((n: any) => n.type === "absence.requested");
    assert.equal(note?.title, "Absence request: Tara Gurung");
    assert.equal(expectOk(await api("GET", "/attendance/absence-requests", O)).length, 0, "not their class");
    assert.equal(expectOk(await api("GET", "/attendance/absence-requests?status=PENDING", T)).length, 1);
    assert.equal((await api("POST", `/attendance/absence-requests/${req.id}/decision`, { ...O, body: { approve: true } })).status, 404);

    expectOk(await api("POST", `/attendance/absence-requests/${req.id}/decision`, { ...T, body: { approve: true, note: "Get well soon" } }));
    assert.equal((await api("POST", `/attendance/absence-requests/${req.id}/decision`, { ...T, body: { approve: false } })).status, 409, "answered once");
    const reg = expectOk(await api("GET", `/attendance/sections/${s.sectionA.id}/${day}`, T));
    assert.equal(reg.students.find((x: any) => x.id === s.student.id).excuse, "Fever");

    await drainOutbox();
    const mine = expectOk(await api("GET", "/attendance/absence-requests", s.G));
    assert.deepEqual([mine.length, mine[0].status, mine[0].decisionNote], [1, "APPROVED", "Get well soon"]);
    assert.ok(expectOk(await api("GET", "/notifications", s.G)).some((n: any) => n.type === "absence.decided" && n.title === "Tara's absence approved"));
  });

  it("class teachers post notices to their own class only, and manage only their own", async () => {
    const s = await setup();
    expectOk(await api("POST", `/guardians/${s.guardianId}/link-user`, { ...s.A, body: { email: s.parent.email } }));
    const tUser = await registerUser();
    const teacher = expectOk(await api("POST", "/teachers", { ...s.A, body: { email: tUser.email } }), 201);
    expectOk(await api("PATCH", `/academic/sections/${s.sectionA.id}`, { ...s.A, body: { classTeacherId: teacher.id } }));
    const T = { token: tUser.token, school: s.schoolId };
    const post = (body: unknown) => api("POST", "/announcements", { ...T, body });

    assert.equal((await post({ title: "Everyone", body: "x", audience: "SCHOOL" })).status, 403);
    assert.equal((await post({ title: "3B", body: "x", audience: "SECTION", sectionId: s.sectionB.id })).status, 403);
    const mine = expectOk(await post({ title: "Bring crayons", body: "Art on Monday", audience: "SECTION", sectionId: s.sectionA.id, roles: ["GUARDIAN"] }), 201);
    assert.ok(expectOk(await api("GET", "/announcements", s.G)).some((a: any) => a.id === mine.id), "3A's guardian sees it");

    // Their own notice: read count and readers; the admin's: neither, and no editing it.
    const adminNotice = expectOk(await api("POST", "/announcements", { ...s.A, body: { title: "Holiday", body: "Closed", audience: "SCHOOL" } }), 201);
    const list = expectOk(await api("GET", "/announcements", T));
    assert.equal(list.find((a: any) => a.id === mine.id).readCount, 0);
    assert.ok(!("readCount" in list.find((a: any) => a.id === adminNotice.id)));
    expectOk(await api("GET", `/announcements/${mine.id}/readers`, T));
    assert.equal((await api("GET", `/announcements/${adminNotice.id}/readers`, T)).status, 403);
    assert.equal((await api("PATCH", `/announcements/${adminNotice.id}`, { ...T, body: { title: "Hacked" } })).status, 403);
    assert.equal((await api("DELETE", `/announcements/${adminNotice.id}`, T)).status, 403);
    expectOk(await api("PATCH", `/announcements/${mine.id}`, { ...T, body: { title: "Bring crayons and paper" } }));
    assert.equal((await api("DELETE", `/announcements/${mine.id}`, T)).status, 204);
  });

  it("announcements reach the right audience, with read tracking", async () => {
    const s = await setup();
    expectOk(await api("POST", `/guardians/${s.guardianId}/link-user`, { ...s.A, body: { email: s.parent.email } }));
    const post = (body: unknown) => api("POST", "/announcements", { ...s.A, body });

    expectOk(await post({ title: "Holiday", body: "School closed Friday", audience: "SCHOOL" }), 201);
    expectOk(await post({ title: "3A trip", body: "Zoo visit", audience: "SECTION", sectionId: s.sectionA.id }), 201);
    expectOk(await post({ title: "3B only", body: "Not for 3A", audience: "SECTION", sectionId: s.sectionB.id }), 201);
    expectOk(await post({ title: "Grade 3", body: "Exams", audience: "GRADE", gradeId: s.grade.id }), 201);
    assert.equal((await post({ title: "Bad", body: "x", audience: "SECTION" })).status, 400);

    // Guardian of a 3A student sees school, grade and 3A, not 3B
    const list = await api("GET", "/announcements", s.G);
    assert.deepEqual(expectOk(list).map((a: any) => a.title).sort(), ["3A trip", "Grade 3", "Holiday"]);
    assert.equal(list.body.meta.unread, 3);
    const hidden = (await api("GET", "/announcements", s.A)).body.data.find((a: any) => a.title === "3B only");
    assert.equal((await api("GET", `/announcements/${hidden.id}`, s.G)).status, 404);

    const holiday = expectOk(list).find((a: any) => a.title === "Holiday");
    assert.equal((await api("POST", `/announcements/${holiday.id}/read`, s.G)).status, 204);
    assert.equal((await api("GET", "/announcements", s.G)).body.meta.unread, 2);
    const forAuthor = (await api("GET", "/announcements", s.A)).body.data;
    assert.deepEqual(forAuthor.find((a: any) => a.title === "Holiday").readCount, 1, "authors see how many have read it");
    assert.equal(forAuthor.find((a: any) => a.title === "3A trip").readCount, 0);
    assert.ok(expectOk(await api("GET", "/announcements", s.G)).every((a: any) => !("readCount" in a)), "families don't see read counts");

    // A notice for guardians only: the guardian sees it, the student doesn't, the admin always does.
    const forParents = expectOk(await post({ title: "Parent meeting", body: "Saturday 10am", audience: "SCHOOL", roles: ["GUARDIAN"] }), 201);
    assert.deepEqual(forParents.roles, ["GUARDIAN"]);
    assert.ok(expectOk(await api("GET", "/announcements", s.G)).some((a: any) => a.title === "Parent meeting"));
    const pupil = await registerUser();
    expectOk(await api("POST", `/students/${s.student.id}/link-user`, { ...s.A, body: { email: pupil.email } }));
    const P = { token: pupil.token, school: s.schoolId };
    const seen = expectOk(await api("GET", "/announcements", P)).map((a: any) => a.title);
    assert.ok(seen.includes("Holiday") && !seen.includes("Parent meeting"), "students don't get parents' notices");
    assert.equal((await api("GET", `/announcements/${forParents.id}`, P)).status, 404);
    assert.equal((await post({ title: "Bad", body: "x", audience: "SCHOOL", roles: ["SCHOOL_ADMIN"] })).status, 400);

    // Who read the parents' notice: the linked guardian hasn't yet, then has; families can't ask.
    const readers = async () => expectOk(await api("GET", `/announcements/${forParents.id}/readers`, s.A));
    let r = await readers();
    assert.deepEqual([r.read.length, r.notRead.map((p: any) => [p.name, p.role])], [0, [["Hari Gurung", "GUARDIAN"]]]);
    expectOk(await api("POST", `/announcements/${forParents.id}/read`, s.G), 204);
    r = await readers();
    assert.deepEqual([r.read.map((p: any) => p.name), r.notRead.length], [["Hari Gurung"], 0]);
    assert.equal((await api("GET", `/announcements/${forParents.id}/readers`, s.G)).status, 403);

    // Guardians cannot publish
    assert.equal((await api("POST", "/announcements", { ...s.G, body: { title: "x", body: "y", audience: "SCHOOL" } })).status, 403);
  });
});
