import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, registerUser, startServer, stopServer, uniqueEmail } from "./helpers.js";

type Ctx = { token: string; school: string };

async function setup() {
  const { admin, schoolId } = await createSchool("Sched");
  const A: Ctx = { token: admin.token, school: schoolId };
  const post = async (path: string, body: unknown) => expectOk(await api("POST", path, { ...A, body }), 201);

  const year = await post("/academic/years", { name: "2026", startDate: "2026-01-01", endDate: "2026-12-31", isCurrent: true });
  const nextYear = await post("/academic/years", { name: "2027", startDate: "2027-01-01", endDate: "2027-12-31" });
  const g8 = await post("/academic/grades", { name: "Grade 8", level: 8 });
  const g9 = await post("/academic/grades", { name: "Grade 9", level: 9 });
  const room = await post("/academic/rooms", { name: "Lab" });
  const math = await post("/academic/subjects", { name: "Math" });
  const sci = await post("/academic/subjects", { name: "Science" });
  const t1 = await post("/teachers", { email: (await registerUser(uniqueEmail("t1"))).email });
  const t2 = await post("/teachers", { email: (await registerUser(uniqueEmail("t2"))).email });
  const secA = await post("/academic/sections", { gradeId: g8.id, academicYearId: year.id, name: "A", capacity: 2 });
  const secB = await post("/academic/sections", { gradeId: g8.id, academicYearId: year.id, name: "B" });
  const next9 = await post("/academic/sections", { gradeId: g9.id, academicYearId: nextYear.id, name: "A" });
  const csA = await post(`/academic/sections/${secA.id}/subjects`, { subjectId: math.id, teacherId: t1.id });
  const csB = await post(`/academic/sections/${secB.id}/subjects`, { subjectId: sci.id, teacherId: t1.id });
  const csB2 = await post(`/academic/sections/${secB.id}/subjects`, { subjectId: math.id, teacherId: t2.id });
  return { A, post, year, nextYear, room, t1, t2, secA, secB, next9, csA, csB, csB2, math };
}

describe("Scheduling and enrollment rules", () => {
  before(startServer);
  after(stopServer);

  it("detects section, teacher and room overlaps; allows back-to-back slots", async () => {
    const s = await setup();
    const tt = (body: unknown) => api("POST", "/academic/timetable", { ...s.A, body });

    expectOk(await tt({ classSubjectId: s.csA.id, dayOfWeek: "MONDAY", startTime: "09:00", endTime: "10:00", roomId: s.room.id }), 201);

    // Teacher t1 also teaches csB (another section) at an overlapping time
    const teacher = await tt({ classSubjectId: s.csB.id, dayOfWeek: "MONDAY", startTime: "09:30", endTime: "10:30" });
    assert.equal(teacher.status, 409);
    assert.match(teacher.body.error.message, /Teacher schedule conflict/);

    // Different teacher, same room, overlapping
    const room = await tt({ classSubjectId: s.csB2.id, dayOfWeek: "MONDAY", startTime: "09:15", endTime: "09:45", roomId: s.room.id });
    assert.equal(room.status, 409);
    assert.match(room.body.error.message, /Room conflict/);

    // Same section double-booked
    const section = await tt({ classSubjectId: s.csA.id, dayOfWeek: "MONDAY", startTime: "09:59", endTime: "10:30" });
    assert.equal(section.status, 409);

    // Back-to-back is fine, so is another day
    expectOk(await tt({ classSubjectId: s.csB.id, dayOfWeek: "MONDAY", startTime: "10:00", endTime: "11:00" }), 201);
    expectOk(await tt({ classSubjectId: s.csB.id, dayOfWeek: "TUESDAY", startTime: "09:00", endTime: "10:00" }), 201);

    // Invalid slot shapes are rejected by validation
    assert.equal((await tt({ classSubjectId: s.csA.id, dayOfWeek: "MONDAY", startTime: "11:00", endTime: "10:00" })).status, 400);

    // Reassigning csB2 to t1 would clash with t1's Monday 09:00-10:00 slot once csB2 is scheduled then
    expectOk(await tt({ classSubjectId: s.csB2.id, dayOfWeek: "WEDNESDAY", startTime: "09:00", endTime: "10:00" }), 201);
    expectOk(await tt({ classSubjectId: s.csA.id, dayOfWeek: "WEDNESDAY", startTime: "09:30", endTime: "10:30" }), 201);
    const reassign = await api("PATCH", `/academic/sections/${s.secB.id}/subjects/${s.csB2.id}`, {
      ...s.A,
      body: { teacherId: s.t1.id },
    });
    assert.equal(reassign.status, 409);

    const t1Monday = expectOk(await api("GET", `/academic/timetable?teacherId=${s.t1.id}&dayOfWeek=MONDAY`, s.A));
    assert.deepEqual(t1Monday.map((e: any) => e.startTime), ["09:00", "10:00"]);
  });

  it("concurrent bookings of the same slot: exactly one wins", async () => {
    const s = await setup();
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        api("POST", "/academic/timetable", {
          ...s.A,
          body: { classSubjectId: s.csA.id, dayOfWeek: "FRIDAY", startTime: "12:00", endTime: "13:00" },
        })
      )
    );
    const statuses = results.map((r) => r.status);
    assert.equal(statuses.filter((x) => x === 201).length, 1, `statuses: ${statuses}`);
    assert.ok(statuses.every((x) => x === 201 || x === 409), `statuses: ${statuses}`);
  });

  it("enforces capacity, one enrollment per year, transfers and promotion", async () => {
    const s = await setup();
    const student = async (firstName: string) => s.post("/students", { firstName, lastName: "S" });
    const [s1, s2, s3] = [await student("One"), await student("Two"), await student("Three")];
    const enroll = (studentId: string, sectionId: string, rollNumber?: string) =>
      api("POST", "/enrollments", { ...s.A, body: { studentId, sectionId, rollNumber } });

    const e1 = expectOk(await enroll(s1.id, s.secA.id, "1"), 201);
    expectOk(await enroll(s2.id, s.secA.id, "2"), 201);

    // Section A (capacity 2) is full
    const full = await enroll(s3.id, s.secA.id);
    assert.equal(full.status, 409);
    assert.match(full.body.error.message, /full/);

    // Same student, same year, another section
    const dup = await enroll(s1.id, s.secB.id);
    assert.equal(dup.status, 409);
    assert.match(dup.body.error.message, /already enrolled/);

    // Roll number taken
    const roll = await enroll(s3.id, s.secB.id, "1");
    expectOk(roll, 201); // different section: fine

    // A second ACTIVE enrollment in another year is refused, as PATCH refuses it: end it or promote.
    const twice = await enroll(s3.id, s.next9.id);
    assert.equal(twice.status, 409);
    assert.match(twice.body.error.message, /another academic year/);
    const rollClash = await api("PATCH", `/enrollments/${e1.id}`, { ...s.A, body: { sectionId: s.secB.id } });
    assert.equal(rollClash.status, 409);
    assert.match(rollClash.body.error.message, /roll number/);

    // Transfer across years is refused; use promotion
    const cross = await api("PATCH", `/enrollments/${e1.id}`, { ...s.A, body: { sectionId: s.next9.id } });
    assert.equal(cross.status, 400);

    // Promote section A to next year's Grade 9 A
    const promoted = expectOk(
      await api("POST", "/enrollments/promote", { ...s.A, body: { fromSectionId: s.secA.id, toSectionId: s.next9.id } })
    );
    assert.equal(promoted.moved, 2);
    const history = expectOk(await api("GET", `/students/${s1.id}`, s.A)).enrollments;
    assert.deepEqual(history.map((e: any) => e.status).sort(), ["ACTIVE", "PROMOTED"]);

    // Withdrawing the student closes the active enrollment
    expectOk(await api("PATCH", `/students/${s1.id}`, { ...s.A, body: { status: "WITHDRAWN" } }));
    const after = expectOk(await api("GET", `/students/${s1.id}`, s.A)).enrollments;
    assert.ok(after.every((e: any) => e.status !== "ACTIVE"));
    assert.equal((await enroll(s1.id, s.secB.id)).status, 400, "inactive students cannot be enrolled");

    // A section with enrollments cannot be deleted; history is preserved
    assert.equal((await api("DELETE", `/academic/sections/${s.secA.id}`, s.A)).status, 409);
  });

  it("lists, searches and paginates students", async () => {
    const s = await setup();
    for (const n of ["Alpha", "Bravo", "Charlie"]) await s.post("/students", { firstName: n, lastName: "Zed", admissionNumber: `ADM-${n}` });
    const page = await api("GET", "/students?pageSize=2&page=1", s.A);
    assert.equal(expectOk(page).length, 2);
    assert.deepEqual(page.body.meta, { page: 1, pageSize: 2, total: 3, totalPages: 2 });
    const search = expectOk(await api("GET", "/students?search=brav", s.A));
    assert.equal(search.length, 1);
    assert.equal((await api("GET", "/students?pageSize=1000", s.A)).status, 400);
    const dupAdm = await api("POST", "/students", { ...s.A, body: { firstName: "D", lastName: "Z", admissionNumber: "ADM-Alpha" } });
    assert.equal(dupAdm.status, 409);
    assert.match(dupAdm.body.error.message, /Admission number/);
  });

  it("review regressions: periods, promotion direction, year resize, subject codes, single current year", async () => {
    const s = await setup();
    // Period with bookings cannot change its times or become a break
    const period = await s.post("/academic/periods", { name: "P1", startTime: "08:00", endTime: "08:45", sortOrder: 1 });
    await s.post("/academic/timetable", { classSubjectId: s.csA.id, dayOfWeek: "THURSDAY", periodId: period.id });
    assert.equal((await api("PATCH", `/academic/periods/${period.id}`, { ...s.A, body: { endTime: "09:00" } })).status, 409);
    assert.equal((await api("PATCH", `/academic/periods/${period.id}`, { ...s.A, body: { isBreak: true } })).status, 409);
    expectOk(await api("PATCH", `/academic/periods/${period.id}`, { ...s.A, body: { name: "First" } }));

    // Promotion must go to a later year
    const back = await api("POST", "/enrollments/promote", { ...s.A, body: { fromSectionId: s.next9.id, toSectionId: s.secA.id } });
    assert.equal(back.status, 400);

    // Shrinking a year so a term falls outside is refused
    await s.post(`/academic/years/${s.year.id}/terms`, { name: "T3", startDate: "2026-09-01", endDate: "2026-12-15" });
    assert.equal((await api("PATCH", `/academic/years/${s.year.id}`, { ...s.A, body: { endDate: "2026-11-30" } })).status, 400);

    // Empty subject codes are stored as NULL, so several are allowed
    const a = await s.post("/academic/subjects", { name: "Art", code: "" });
    await s.post("/academic/subjects", { name: "Music", code: "" });
    assert.equal(a.code, null);

    // Concurrent set-current calls leave exactly one current year
    await Promise.all([
      api("PATCH", `/academic/years/${s.year.id}/set-current`, s.A),
      api("PATCH", `/academic/years/${s.nextYear.id}/set-current`, s.A),
      api("PATCH", `/academic/years/${s.year.id}/set-current`, s.A),
    ]);
    const years = expectOk(await api("GET", "/academic/years", s.A));
    assert.equal(years.filter((y: any) => y.isCurrent).length, 1);
  });

  it("setup rules: no overlaps, no case-only duplicates, no Saturday lessons, and every change audited", async () => {
    const s = await setup();
    const status = async (method: string, path: string, body?: unknown) => (await api(method, path, { ...s.A, body })).status;

    // Years, terms and periods can't overlap; touching ends are fine.
    assert.equal(await status("POST", "/academic/years", { name: "2026b", startDate: "2026-06-01", endDate: "2027-05-31" }), 400);
    await s.post(`/academic/years/${s.year.id}/terms`, { name: "T1", startDate: "2026-01-01", endDate: "2026-04-30" });
    assert.equal(await status("POST", `/academic/years/${s.year.id}/terms`, { name: "T2", startDate: "2026-04-15", endDate: "2026-08-31" }), 400);
    assert.equal(await status("POST", `/academic/years/${s.year.id}/terms`, { name: "T2", startDate: "2026-04-30", endDate: "2026-08-31" }), 400, "end dates are inclusive");
    assert.equal(await status("POST", `/academic/years/${s.year.id}/terms`, { name: "t1", startDate: "2026-05-01", endDate: "2026-08-31" }), 409);
    const p1 = await s.post("/academic/periods", { name: "P1", startTime: "10:00", endTime: "10:45", sortOrder: 1 });
    assert.equal(await status("POST", "/academic/periods", { name: "P2", startTime: "10:30", endTime: "11:15", sortOrder: 2 }), 400);
    await s.post("/academic/periods", { name: "P2", startTime: "10:45", endTime: "11:30", sortOrder: 2 });

    // Names differing only in capitals are duplicates; admission numbers are stored in capitals.
    assert.equal(await status("POST", "/academic/subjects", { name: "MATH" }), 409);
    assert.equal(await status("POST", "/academic/rooms", { name: "lab" }), 409);
    assert.equal(await status("PATCH", `/academic/subjects/${s.math.id}`, { name: "math" }), 200, "renaming itself in another case is fine");
    const kid = await s.post("/students", { firstName: "Asha", lastName: "Rai", admissionNumber: "adm-1" });
    assert.equal(kid.admissionNumber, "ADM-1");
    assert.equal(await status("POST", "/students", { firstName: "B", lastName: "C", admissionNumber: "ADM-1" }), 409);
    assert.equal(await status("POST", "/students", { firstName: "B", lastName: "C", dateOfBirth: "2999-01-01" }), 400);

    // Saturday is the weekly holiday.
    assert.equal(await status("POST", "/academic/timetable", { classSubjectId: s.csA.id, dayOfWeek: "SATURDAY", periodId: p1.id }), 400);

    // Family roles come with a linked record, not from the Members page.
    const stranger = await registerUser();
    assert.equal(await status("POST", "/members", { email: stranger.email, roleName: "GUARDIAN" }), 400);
    assert.equal(await status("POST", "/members", { email: stranger.email, roleName: "STUDENT" }), 400);

    // Setup changes leave an audit trail with before/after values.
    const room = await s.post("/academic/rooms", { name: "Hall" });
    expectOk(await api("PATCH", `/academic/rooms/${room.id}`, { ...s.A, body: { name: "Main hall" } }));
    assert.equal(await status("DELETE", `/academic/rooms/${room.id}`), 204);
    const trail = expectOk(await api("GET", `/audit-logs?entityId=${room.id}`, s.A));
    assert.deepEqual(trail.map((l: any) => l.action).sort(), ["room.create", "room.delete", "room.update"]);
    assert.equal(trail.find((l: any) => l.action === "room.update").oldValues.name, "Hall");
    const actions = new Set(expectOk(await api("GET", "/audit-logs?pageSize=100", s.A)).map((l: any) => l.action));
    for (const a of ["academic_year.create", "term.create", "subject.create", "grade.create", "section.create", "class_subject.add", "period.create"]) {
      assert.ok(actions.has(a), `${a} is audited`);
    }
  });
});
