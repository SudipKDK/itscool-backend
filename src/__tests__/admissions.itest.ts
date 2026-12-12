import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, registerUser, startServer, stopServer } from "./helpers.js";

describe("Admissions", () => {
  before(startServer);
  after(stopServer);

  it("moves an enquiry through the pipeline and enrols it exactly once, as one transaction", async () => {
    const s = await createSchool("Admit School");
    const A = { token: s.admin.token, school: s.schoolId };
    const post = async (path: string, body: unknown, status = 201) => expectOk(await api("POST", path, { ...A, body }), status);
    const year = await post("/academic/years", { name: "Y", startDate: "2026-01-01", endDate: "2026-12-31", isCurrent: true });
    const g5 = await post("/academic/grades", { name: "Class 5", level: 5 });
    const g6 = await post("/academic/grades", { name: "Class 6", level: 6 });
    const s5 = await post("/academic/sections", { gradeId: g5.id, academicYearId: year.id, name: "A" });
    const s6 = await post("/academic/sections", { gradeId: g6.id, academicYearId: year.id, name: "A" });
    const base = { academicYearId: year.id, gradeId: g5.id, firstName: "Nima", lastName: "Sherpa", guardianFirstName: "Pasang", guardianLastName: "Sherpa", dateOfBirth: "2016-04-02" };

    assert.equal((await api("POST", "/admissions", { ...A, body: base })).status, 400, "needs a way to reach the family");
    const a = await post("/admissions", { ...base, guardianPhone: "+977 9801234567", source: "Walk-in" });
    assert.equal(a.stage, "ENQUIRY");
    assert.equal(expectOk(await api("GET", "/admissions?search=pasang", A)).length, 1);

    const patch = (body: unknown) => api("PATCH", `/admissions/${a.id}`, { ...A, body });
    assert.equal(expectOk(await patch({ stage: "APPLIED" })).stage, "APPLIED");
    assert.equal(expectOk(await patch({ notes: "Sibling in Class 7" })).notes, "Sibling in Class 7");
    assert.equal(expectOk(await patch({ declineReason: "stray" })).declineReason, null, "a reason only sticks to declined applications");
    assert.equal((await patch({ guardianPhone: null })).status, 400, "an edit cannot leave the family unreachable");
    assert.equal((await patch({ stage: "ENROLLED" })).status, 400, "enrolment only through /enrol");

    assert.equal((await api("POST", `/admissions/${a.id}/enrol`, { ...A, body: { sectionId: s6.id } })).status, 400, "wrong class");
    const done = await post(`/admissions/${a.id}/enrol`, { sectionId: s5.id, rollNumber: "7", admissionNumber: "ADM-77" });
    assert.equal(done.stage, "ENROLLED");
    const student = expectOk(await api("GET", `/students/${done.student.id}`, A));
    assert.deepEqual([student.firstName, student.admissionNumber, student.enrollments[0].section.id, student.enrollments[0].rollNumber], ["Nima", "ADM-77", s5.id, "7"]);
    assert.equal(student.guardians[0].guardian.phone, "+977 9801234567");
    assert.equal(student.guardians[0].isPrimary, true);

    assert.equal((await api("POST", `/admissions/${a.id}/enrol`, { ...A, body: { sectionId: s5.id } })).status, 409, "never twice");
    assert.equal((await patch({ notes: "x" })).status, 409);
    assert.equal((await api("DELETE", `/admissions/${a.id}`, A)).status, 409);
    assert.equal(expectOk(await api("GET", `/students?search=Nima`, A)).length, 1);
    assert.ok(expectOk(await api("GET", "/audit-logs", A)).some((l: any) => l.action === "admission.enrol"));

    // Declined applications can't be enrolled; other schools and teachers can't touch them.
    const b = await post("/admissions", { ...base, firstName: "Dawa", guardianEmail: "dawa@example.test" });
    // Paged, newest first; stage counts cover every match, not just the page.
    const page1 = await api("GET", "/admissions?pageSize=1", A);
    assert.deepEqual(expectOk(page1).map((x: any) => x.id), [b.id]);
    assert.deepEqual(page1.body.meta, { page: 1, pageSize: 1, total: 2, totalPages: 2, stageCounts: { ENQUIRY: 1, APPLIED: 0, OFFERED: 0, ENROLLED: 1, DECLINED: 0 } });
    assert.deepEqual(expectOk(await api("GET", "/admissions?pageSize=1&page=2", A)).map((x: any) => x.id), [a.id]);
    expectOk(await api("PATCH", `/admissions/${b.id}`, { ...A, body: { stage: "DECLINED", declineReason: "No seats" } }));
    assert.equal((await api("POST", `/admissions/${b.id}/enrol`, { ...A, body: { sectionId: s5.id } })).status, 409);
    const other = await createSchool("Other School");
    assert.equal((await api("PATCH", `/admissions/${b.id}`, { token: other.admin.token, school: other.schoolId, body: { notes: "x" } })).status, 404);
    assert.equal((await api("POST", "/admissions", { token: other.admin.token, school: other.schoolId, body: { ...base, guardianPhone: "+977 9800000000" } })).status, 404, "another school's year and class");
    expectOk(await api("DELETE", `/admissions/${b.id}`, A), 204);
    const actions = expectOk(await api("GET", "/audit-logs", A)).map((l: any) => l.action);
    assert.ok(actions.includes("admission.update") && actions.includes("admission.delete"), "edits and deletions leave a trail");
    const teacher = await registerUser();
    await post("/teachers", { email: teacher.email });
    assert.equal((await api("POST", "/admissions", { token: teacher.token, school: s.schoolId, body: { ...base, guardianPhone: "+977 9800000000" } })).status, 403);
    assert.equal((await api("GET", "/admissions", { token: teacher.token, school: s.schoolId })).status, 403, "teachers can't read families' enquiries");
  });
});
