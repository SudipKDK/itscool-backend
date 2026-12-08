/**
 * Phase E: copying a section's timetable into another section (e.g. last year's 8A into this year's).
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, registerUser, startServer, stopServer } from "./helpers.js";

describe("Timetable clone", () => {
  before(startServer);
  after(stopServer);

  it("copies lessons and subjects, refuses to overwrite unless asked, and is all-or-nothing on conflicts", async () => {
    const { admin, schoolId } = await createSchool("Clone");
    const A = { token: admin.token, school: schoolId };
    const post = async (path: string, body: unknown, status = 201) => expectOk(await api("POST", path, { ...A, body }), status);
    const week = async (sectionId: string) => expectOk(await api("GET", `/academic/timetable?sectionId=${sectionId}`, A));

    const tUser = await registerUser();
    const teacher = await post("/teachers", { email: tUser.email });
    const grade = await post("/academic/grades", { name: "Grade 8", level: 8 });
    const lastYear = await post("/academic/years", { name: "2025", startDate: "2025-01-01", endDate: "2025-12-31" });
    const thisYear = await post("/academic/years", { name: "2026", startDate: "2026-01-01", endDate: "2026-12-31", isCurrent: true });
    const old8A = await post("/academic/sections", { gradeId: grade.id, academicYearId: lastYear.id, name: "A" });
    const new8A = await post("/academic/sections", { gradeId: grade.id, academicYearId: thisYear.id, name: "A" });

    const maths = await post("/academic/subjects", { name: "Maths" });
    const science = await post("/academic/subjects", { name: "Science" });
    const csMaths = await post(`/academic/sections/${old8A.id}/subjects`, { subjectId: maths.id, teacherId: teacher.id });
    const csSci = await post(`/academic/sections/${old8A.id}/subjects`, { subjectId: science.id });
    await post("/academic/timetable", { classSubjectId: csMaths.id, dayOfWeek: "MONDAY", startTime: "09:00", endTime: "09:45" });
    await post("/academic/timetable", { classSubjectId: csSci.id, dayOfWeek: "TUESDAY", startTime: "10:00", endTime: "10:45" });

    // First copy creates both class subjects (Maths keeps its teacher) and both lessons.
    const res = await post("/academic/timetable/clone", { fromSectionId: old8A.id, toSectionId: new8A.id });
    assert.deepEqual(res, { lessons: 2, subjectsAdded: 2, replaced: 0 });
    const copied = await week(new8A.id);
    assert.deepEqual(copied.map((e: any) => [e.dayOfWeek, e.startTime, e.classSubject.subject.name]), [["MONDAY", "09:00", "Maths"], ["TUESDAY", "10:00", "Science"]]);
    assert.equal(copied[0].classSubject.teacher.id, teacher.id);

    // A second copy is refused unless replace is set; with it, nothing is duplicated.
    assert.equal((await api("POST", "/academic/timetable/clone", { ...A, body: { fromSectionId: old8A.id, toSectionId: new8A.id } })).status, 409);
    assert.deepEqual(await post("/academic/timetable/clone", { fromSectionId: old8A.id, toSectionId: new8A.id, replace: true }), { lessons: 2, subjectsAdded: 0, replaced: 2 });
    assert.equal((await week(new8A.id)).length, 2);

    // The teacher is already busy Monday 09:00 this year (in new 8A), so copying into 8B clashes
    // on the teacher, and the whole copy rolls back: no lessons, no half-created subjects.
    const new8B = await post("/academic/sections", { gradeId: grade.id, academicYearId: thisYear.id, name: "B" });
    const clash = await api("POST", "/academic/timetable/clone", { ...A, body: { fromSectionId: old8A.id, toSectionId: new8B.id } });
    assert.equal(clash.status, 409);
    assert.match(clash.body.error.message, /Teacher schedule conflict/);
    assert.equal((await week(new8B.id)).length, 0);
    assert.equal(expectOk(await api("GET", `/academic/sections/${new8B.id}`, A)).classSubjects.length, 0);

    // Validation and permissions.
    assert.equal((await api("POST", "/academic/timetable/clone", { ...A, body: { fromSectionId: new8A.id, toSectionId: new8A.id } })).status, 400);
    const T = { token: tUser.token, school: schoolId };
    assert.equal((await api("POST", "/academic/timetable/clone", { ...T, body: { fromSectionId: old8A.id, toSectionId: new8B.id } })).status, 403);
  });
});
