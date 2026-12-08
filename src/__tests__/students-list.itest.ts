import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, startServer, stopServer } from "./helpers.js";

describe("Student list", () => {
  before(startServer);
  after(stopServer);

  it("filters by grade and sorts by name, admission number or admission date, with stable pages", async () => {
    const s = await createSchool("List School");
    const A = { token: s.admin.token, school: s.schoolId };
    const post = async (path: string, body: unknown) => expectOk(await api("POST", path, { ...A, body }), 201);
    const year = await post("/academic/years", { name: "Y", startDate: "2026-01-01", endDate: "2026-12-31", isCurrent: true });
    const g1 = await post("/academic/grades", { name: "G1", level: 1 });
    const g2 = await post("/academic/grades", { name: "G2", level: 2 });
    const s1 = await post("/academic/sections", { gradeId: g1.id, academicYearId: year.id, name: "A" });
    const s2 = await post("/academic/sections", { gradeId: g2.id, academicYearId: year.id, name: "A" });
    const add = (firstName: string, admissionNumber: string | null, sectionId: string) =>
      post("/students", { firstName, lastName: "X", admissionNumber, enrollment: { sectionId } });
    await add("Cara", "ADM-2", s1.id);
    await add("Abel", "ADM-10", s1.id);
    await add("Bina", null, s2.id);

    const names = (rows: { firstName: string }[]) => rows.map((r) => r.firstName);
    const list = async (qs: string) => expectOk(await api("GET", `/students?${qs}`, A));

    assert.deepEqual(names(await list(`gradeId=${g1.id}`)), ["Abel", "Cara"]);
    assert.deepEqual(names(await list("sort=name&order=desc")), ["Cara", "Bina", "Abel"]);
    assert.deepEqual(names(await list("sort=admissionNumber")), ["Cara", "Abel", "Bina"], "numeric order (ADM-2 before ADM-10), missing numbers last");
    assert.deepEqual(names(await list("sort=createdAt&order=desc")), ["Bina", "Abel", "Cara"]);
    const pages = [...(await list("pageSize=2&page=1")), ...(await list("pageSize=2&page=2"))];
    assert.deepEqual(names(pages), ["Abel", "Bina", "Cara"]);
    assert.equal((await api("GET", "/students?sort=dob", A)).status, 400);
  });
});
