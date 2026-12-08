/**
 * Self-scoped portal endpoints: GET /guardians/me and GET /students/me.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, registerUser, startServer, stopServer, uniqueEmail } from "./helpers.js";

const year = new Date().getUTCFullYear();

describe("Portal /me endpoints", () => {
  before(startServer);
  after(stopServer);

  it("returns the caller's own guardian profile and student record, and 404s for anyone unlinked", async () => {
    const { admin, schoolId } = await createSchool("Portal");
    const A = { token: admin.token, school: schoolId };
    const post = async (path: string, body: unknown) => expectOk(await api("POST", path, { ...A, body }), 201);
    const y = await post("/academic/years", { name: `${year}`, startDate: `${year - 1}-01-01`, endDate: `${year + 1}-12-31`, isCurrent: true });
    const grade = await post("/academic/grades", { name: "Grade 5", level: 5 });
    const section = await post("/academic/sections", { gradeId: grade.id, academicYearId: y.id, name: "A" });

    const parent = await registerUser(uniqueEmail("parent"));
    const child = await post("/students", {
      firstName: "Asha",
      lastName: "Rai",
      enrollment: { sectionId: section.id },
      guardians: [{ relationship: "Mother", isPrimary: true, guardian: { firstName: "Mina", lastName: "Rai", email: parent.email } }],
    });
    const other = await post("/students", { firstName: "Other", lastName: "Family", enrollment: { sectionId: section.id } }); // never visible to this family

    // Linked guardian sees exactly their own child, with the current section.
    expectOk(await api("POST", `/guardians/${child.guardians[0].guardian.id}/link-user`, { ...A, body: { email: parent.email } }));
    const G = { token: parent.token, school: schoolId };
    const me = expectOk(await api("GET", "/guardians/me", G));
    assert.equal(me.firstName, "Mina");
    assert.deepEqual(me.students.map((s: any) => s.student.id), [child.id]);
    assert.equal(me.students[0].student.enrollments[0].section.id, section.id);
    // ...and can open that child's record, but has no student record of their own.
    expectOk(await api("GET", `/students/${child.id}`, G));
    assert.equal((await api("GET", "/students/me", G)).status, 404);

    // A student account is linked through the API, which also grants the STUDENT role.
    const pupil = await registerUser(uniqueEmail("pupil"));
    expectOk(await api("POST", `/students/${child.id}/link-user`, { ...A, body: { email: pupil.email } }));
    const S = { token: pupil.token, school: schoolId };
    const mine = expectOk(await api("GET", "/students/me", S));
    assert.equal(mine.id, child.id);
    assert.equal(mine.enrollments[0].section.id, section.id);
    assert.equal((await api("GET", "/guardians/me", S)).status, 404);
    assert.equal((await api("POST", `/students/${other.id}/link-user`, { ...A, body: { email: pupil.email } })).status, 409);

    // Timetable and attendance: visible to the student and their guardian, never to another family.
    const subject = await post("/academic/subjects", { name: "Maths" });
    const cs = await post(`/academic/sections/${section.id}/subjects`, { subjectId: subject.id });
    await post("/academic/timetable", { classSubjectId: cs.id, dayOfWeek: "MONDAY", startTime: "09:00", endTime: "09:45" });
    const today = new Date().toISOString().slice(0, 10);
    expectOk(await api("PUT", `/attendance/sections/${section.id}/${today}`, { ...A, body: { records: [{ studentId: child.id, status: "ABSENT" }, { studentId: other.id, status: "PRESENT" }], submit: true } }));
    for (const viewer of [G, S]) {
      const week = expectOk(await api("GET", `/students/${child.id}/timetable`, viewer));
      assert.equal(week.length, 1);
      assert.equal(week[0].classSubject.subject.name, "Maths");
      const report = expectOk(await api("GET", `/attendance/reports/students/${child.id}?from=${today}&to=${today}`, viewer));
      assert.equal(report.counts.ABSENT, 1);
    }
    assert.equal((await api("GET", `/students/${other.id}/timetable`, G)).status, 404);
    assert.equal((await api("GET", `/students/${other.id}/timetable`, S)).status, 404);
    assert.equal((await api("POST", `/students/${child.id}/link-user`, { ...G, body: { email: parent.email } })).status, 403);

    // Not a member of the school at all: blocked before reaching the lookup.
    const outsider = await registerUser();
    assert.equal((await api("GET", "/guardians/me", { token: outsider.token, school: schoolId })).status, 403);
  });
});
