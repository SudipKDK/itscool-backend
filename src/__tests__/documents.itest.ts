/**
 * Phase I: files in private storage, with each owner's access rule enforced on every download.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/prisma.js";
import { api, createSchool, expectOk, racedAgainst, registerUser, startServer, stopServer, uniqueEmail } from "./helpers.js";

const year = new Date().getUTCFullYear();
const PDF = Buffer.from("%PDF-1.4\n% test document\n%%EOF\n");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

describe("Documents", () => {
  before(startServer);
  after(stopServer);

  it("stores verified files privately and lets only the right people download them", async () => {
    const { admin, schoolId } = await createSchool("Docs");
    const A = { token: admin.token, school: schoolId };
    const post = async (path: string, body: unknown, status = 201) => expectOk(await api("POST", path, { ...A, body }), status);
    type Who = { token: string; school: string };
    const upload = (path: string, who: Who, bytes: Uint8Array, name: string, extra = "") =>
      api("POST", `${path}?name=${encodeURIComponent(name)}${extra}`, { ...who, rawBody: bytes, headers: { "content-type": "application/octet-stream" } });
    const link = (id: string, who: Who) => api("GET", `/documents/${id}/download`, who);

    const y = await post("/academic/years", { name: `${year}`, startDate: `${year - 1}-01-01`, endDate: `${year + 1}-12-31`, isCurrent: true });
    const grade = await post("/academic/grades", { name: "Grade 4", level: 4 });
    const secA = await post("/academic/sections", { gradeId: grade.id, academicYearId: y.id, name: "A" });
    const secB = await post("/academic/sections", { gradeId: grade.id, academicYearId: y.id, name: "B" });
    const tUser = await registerUser();
    const teacher = await post("/teachers", { email: tUser.email });
    const cs = await post(`/academic/sections/${secA.id}/subjects`, { subjectId: (await post("/academic/subjects", { name: "English" })).id, teacherId: teacher.id });

    const family = async (first: string, sectionId: string) => {
      const parent = await registerUser(uniqueEmail("parent"));
      const s = await post("/students", {
        firstName: first,
        lastName: "Test",
        enrollment: { sectionId },
        guardians: [{ relationship: "Parent", guardian: { firstName: "P", lastName: first, email: parent.email } }],
      });
      expectOk(await api("POST", `/guardians/${s.guardians[0].guardian.id}/link-user`, { ...A, body: { email: parent.email } }));
      return { student: s, G: { token: parent.token, school: schoolId } };
    };
    const asha = await family("Asha", secA.id);
    const other = await family("Chandra", secB.id); // another family, another section
    const pupil = await registerUser(uniqueEmail("pupil"));
    expectOk(await api("POST", `/students/${asha.student.id}/link-user`, { ...A, body: { email: pupil.email } }));
    const S = { token: pupil.token, school: schoolId };
    const T = { token: tUser.token, school: schoolId };
    const records = `/students/${asha.student.id}/documents`;

    // Upload safety: type from bytes, sane names, size limit.
    const res = await upload(records, A, PDF, "../scans/Birth Cert.PDF", "&category=BIRTH_CERTIFICATE");
    assert.equal(res.status, 201);
    const cert = res.body.data;
    assert.deepEqual([cert.name, cert.contentType, cert.size, cert.visibleToFamily], ["Birth Cert.pdf", "application/pdf", PDF.length, false]);
    assert.equal(cert.key, undefined); // the storage key never leaves the server
    assert.equal((await upload(records, A, Buffer.from("<html><script>alert(1)</script>"), "report.pdf")).status, 415);
    assert.equal((await upload(records, A, Buffer.alloc(0), "empty.pdf")).status, 400);
    const huge = await upload(records, A, Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]), "huge.pdf");
    assert.deepEqual([huge.status, huge.body.error.code], [413, "TOO_LARGE"]);
    assert.equal((await upload(records, T, PDF, "x.pdf")).status, 403); // teachers can't manage records
    assert.equal((await api("GET", records, T)).status, 403);

    // The signed link serves the exact bytes as a forced download, briefly.
    const adminLink = expectOk(await link(cert.id, A));
    assert.equal(adminLink.expiresIn, 60);
    const fetched = await fetch(adminLink.url);
    assert.equal(fetched.status, 200);
    assert.match(fetched.headers.get("content-disposition") ?? "", /^attachment; filename="Birth Cert.pdf"/);
    assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), PDF);

    // Families: nothing until staff share it, then only their own child's.
    assert.deepEqual(expectOk(await api("GET", records, asha.G)), []);
    assert.equal((await link(cert.id, asha.G)).status, 404);
    expectOk(await api("PATCH", `/documents/${cert.id}`, { ...A, body: { visibleToFamily: true } }));
    assert.equal(expectOk(await api("GET", records, asha.G)).length, 1);
    expectOk(await link(cert.id, asha.G));
    expectOk(await link(cert.id, S));
    assert.equal((await api("GET", records, other.G)).status, 404);
    assert.equal((await link(cert.id, other.G)).status, 404);

    // Homework worksheet: the subject teacher uploads; that class's families can download.
    const hw = expectOk(await api("POST", "/assignments", { ...T, body: { classSubjectId: cs.id, title: "Essay", instructions: "See worksheet", dueAt: new Date(Date.now() + 86_400_000).toISOString() } }), 201);
    const sheetRes = await upload(`/assignments/${hw.id}/documents`, T, PDF, "worksheet.pdf");
    assert.equal(sheetRes.status, 201);
    const sheet = sheetRes.body.data;
    assert.equal((await upload(`/assignments/${hw.id}/documents`, asha.G, PDF, "x.pdf")).status, 403);
    const [seen] = expectOk(await api("GET", `/students/${asha.student.id}/assignments`, S));
    assert.deepEqual(seen.documents.map((d: any) => d.name), ["worksheet.pdf"]);
    expectOk(await link(sheet.id, S));
    expectOk(await link(sheet.id, asha.G));
    assert.equal((await link(sheet.id, other.G)).status, 404);

    // Submission files: only the student, only after handing in, only until graded.
    const subDocs = `/students/${asha.student.id}/assignments/${hw.id}/documents`;
    assert.equal((await upload(subDocs, S, JPEG, "photo.jpg")).status, 400);
    expectOk(await api("PUT", `/students/${asha.student.id}/assignments/${hw.id}/submission`, { ...S, body: { body: "Essay attached" } }));
    assert.equal((await upload(subDocs, asha.G, JPEG, "photo.jpg")).status, 403);
    const photoRes = await upload(subDocs, S, JPEG, "my essay page 1.jpeg");
    assert.equal(photoRes.status, 201);
    const photo = photoRes.body.data;
    assert.equal(photo.name, "my essay page 1.jpg");
    const roster = expectOk(await api("GET", `/assignments/${hw.id}/submissions`, T));
    assert.deepEqual(roster[0].submission.documents.map((d: any) => d.id), [photo.id]);
    expectOk(await link(photo.id, T));
    expectOk(await link(photo.id, asha.G));
    assert.equal((await link(photo.id, other.G)).status, 404);
    expectOk(await api("PUT", `/assignments/${hw.id}/submissions/${asha.student.id}/grade`, { ...T, body: { points: null, feedback: "Good" } }));
    assert.equal((await upload(subDocs, S, JPEG, "late.jpg")).status, 409);
    assert.equal((await api("DELETE", `/documents/${photo.id}`, S)).status, 409);

    // A grade landing mid-request still locks the work: neither a re-submit nor a new file gets in.
    const hw2 = expectOk(await api("POST", "/assignments", { ...T, body: { classSubjectId: cs.id, title: "Poem", instructions: "Write one", dueAt: new Date(Date.now() + 86_400_000).toISOString() } }), 201);
    const sub2 = `/students/${asha.student.id}/assignments/${hw2.id}`;
    expectOk(await api("PUT", `${sub2}/submission`, { ...S, body: { body: "Draft" } }));
    const gradeNow = (tx: Parameters<Parameters<typeof racedAgainst>[0]>[0]) =>
      tx.assignmentSubmission.updateMany({ where: { assignmentId: hw2.id, studentId: asha.student.id }, data: { points: null, feedback: "Seen", gradedAt: new Date() } });
    assert.equal((await racedAgainst(gradeNow, () => api("PUT", `${sub2}/submission`, { ...S, body: { body: "Rewritten" } }))).status, 409);
    await prisma.assignmentSubmission.updateMany({ where: { assignmentId: hw2.id }, data: { gradedAt: null } });
    assert.equal((await racedAgainst(gradeNow, () => upload(`${sub2}/documents`, S, JPEG, "sneaky.jpg"))).status, 409);
    const kept = await prisma.assignmentSubmission.findFirstOrThrow({ where: { assignmentId: hw2.id }, include: { documents: true } });
    assert.deepEqual([kept.body, kept.documents.length], ["Draft", 0]);

    // Homework whose worksheet was removed can still be deleted (the file record no longer blocks it).
    const hw3 = expectOk(await api("POST", "/assignments", { ...T, body: { classSubjectId: cs.id, title: "Spare", instructions: "-", dueAt: new Date(Date.now() + 86_400_000).toISOString() } }), 201);
    const spare = (await upload(`/assignments/${hw3.id}/documents`, T, PDF, "spare.pdf")).body.data;
    assert.equal((await api("DELETE", `/documents/${spare.id}`, T)).status, 204);
    assert.equal((await api("DELETE", `/assignments/${hw3.id}`, T)).status, 204);
    assert.equal((await prisma.document.findUniqueOrThrow({ where: { id: spare.id } })).assignmentId, null);

    // Removal is a soft delete: access stops at once and the audit trail keeps the history.
    assert.equal((await api("DELETE", `/documents/${cert.id}`, asha.G)).status, 403);
    assert.equal((await api("DELETE", `/documents/${cert.id}`, A)).status, 204);
    assert.deepEqual(expectOk(await api("GET", records, asha.G)), []);
    assert.equal((await link(cert.id, A)).status, 404);
    const actions = expectOk(await api("GET", "/audit-logs", A)).map((l: any) => l.action);
    assert.ok(actions.includes("document.upload") && actions.includes("document.remove"));
  });
});
