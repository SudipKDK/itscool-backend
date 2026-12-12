import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, startServer, stopServer } from "./helpers.js";

describe("Student CSV import", () => {
  before(startServer);
  after(stopServer);

  it("dry run checks without saving, reports the failing row, and imports all-or-nothing", async () => {
    const s = await createSchool("Import School");
    const A = { token: s.admin.token, school: s.schoolId };
    const post = async (path: string, body: unknown, status = 201) => expectOk(await api("POST", path, { ...A, body }), status);
    const year = await post("/academic/years", { name: "Y", startDate: "2026-01-01", endDate: "2026-12-31", isCurrent: true });
    const grade = await post("/academic/grades", { name: "G1", level: 1 });
    const section = await post("/academic/sections", { gradeId: grade.id, academicYearId: year.id, name: "A" });
    const row = (firstName: string, admissionNumber: string) => ({
      firstName,
      lastName: "Rai",
      admissionNumber,
      enrollment: { sectionId: section.id, rollNumber: admissionNumber.slice(-1) },
      guardians: [{ relationship: "Mother", isPrimary: true, guardian: { firstName: "Sita", lastName: "Rai", phone: "+977 9800000000" } }],
    });
    const count = async () => (await api("GET", "/students", A)).body.meta.total;

    assert.deepEqual(await post("/students/import", { rows: [row("Abel", "IMP-1"), row("Bina", "IMP-2")] }, 200), { dryRun: true, imported: 0, valid: 2 });
    assert.equal(await count(), 0, "dry run saves nothing");

    const dup = await api("POST", "/students/import", { ...A, body: { dryRun: false, rows: [row("Abel", "IMP-1"), row("Cara", "IMP-1")] } });
    assert.equal(dup.status, 409);
    assert.match(dup.body.error.message, /^Row 2: Admission number/);
    assert.equal(await count(), 0, "a failing row rolls back the whole file");

    const bad = await api("POST", "/students/import", { ...A, body: { rows: [{ lastName: "Rai" }] } });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error.message, /body\.rows\.0\.firstName/);

    assert.deepEqual(await post("/students/import", { dryRun: false, rows: [row("Abel", "IMP-1"), row("Bina", "IMP-2")] }), { dryRun: false, imported: 2, valid: 2 });
    assert.equal(await count(), 2);
    const abel = (await api("GET", "/students?search=Abel", A)).body.data[0];
    const detail = expectOk(await api("GET", `/students/${abel.id}`, A));
    assert.equal(detail.guardians.length, 1, "guardian created and linked like a single admission");
  });
});
