/**
 * Milestone 5 (without PDFs): teacher enters marks, admin publishes, the family is notified and
 * sees the report card; marks are locked after publishing and every change is audited.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, racedAgainst, registerUser, startServer, stopServer, uniqueEmail } from "./helpers.js";
import { prisma } from "../lib/prisma.js";
import { drainOutbox } from "../worker/outbox.js";
import { closeQueues } from "../lib/queue.js";

const year = new Date().getUTCFullYear();

describe("Exams and results", () => {
  before(startServer);
  after(async () => {
    await closeQueues();
    await stopServer();
  });

  it("runs an exam from setup to a published report card", async () => {
    const { admin, schoolId } = await createSchool("Exams");
    const A = { token: admin.token, school: schoolId };
    const post = async (path: string, body: unknown, status = 201) => expectOk(await api("POST", path, { ...A, body }), status);

    const y = await post("/academic/years", { name: `${year}`, startDate: `${year - 1}-01-01`, endDate: `${year + 1}-12-31`, isCurrent: true });
    const grade = await post("/academic/grades", { name: "Grade 6", level: 6 });
    const section = await post("/academic/sections", { gradeId: grade.id, academicYearId: y.id, name: "A" });
    const mathsT = await registerUser();
    const sciT = await registerUser();
    const tMaths = await post("/teachers", { email: mathsT.email });
    const tSci = await post("/teachers", { email: sciT.email });
    const maths = await post("/academic/subjects", { name: "Maths" });
    const science = await post("/academic/subjects", { name: "Science" });
    await post(`/academic/sections/${section.id}/subjects`, { subjectId: maths.id, teacherId: tMaths.id });
    await post(`/academic/sections/${section.id}/subjects`, { subjectId: science.id, teacherId: tSci.id });

    const parent = await registerUser(uniqueEmail("parent"));
    const asha = await post("/students", {
      firstName: "Asha",
      lastName: "Rai",
      enrollment: { sectionId: section.id },
      guardians: [{ relationship: "Mother", guardian: { firstName: "Mina", lastName: "Rai", email: parent.email } }],
    });
    const bikash = await post("/students", { firstName: "Bikash", lastName: "Shah", enrollment: { sectionId: section.id } });
    const chandra = await post("/students", { firstName: "Chandra", lastName: "KC", enrollment: { sectionId: section.id } });
    expectOk(await api("POST", `/guardians/${asha.guardians[0].guardian.id}/link-user`, { ...A, body: { email: parent.email } }));
    const G = { token: parent.token, school: schoolId };

    // Admin: grading scale and exam with every subject of 6A.
    assert.equal((await api("PUT", "/exams/grading-scale", { ...A, body: { bands: [{ label: "A", minPercent: 80 }, { label: "C", minPercent: 40 }] } })).status, 400, "needs a band from 0%");
    expectOk(await api("PUT", "/exams/grading-scale", { ...A, body: { bands: [{ label: "A", minPercent: 80 }, { label: "B", minPercent: 60 }, { label: "C", minPercent: 40 }, { label: "NG", minPercent: 0 }] } }));
    const exam = await post("/exams", { academicYearId: y.id, name: "Mid-term" });
    assert.equal((await api("POST", "/exams", { ...A, body: { academicYearId: y.id, name: "Mid-term" } })).status, 409);
    assert.deepEqual(await post(`/exams/${exam.id}/subjects`, { sectionIds: [section.id], maxMarks: 100, passMarks: 40 }), { added: 2, skipped: 0 });
    const detail = expectOk(await api("GET", `/exams/${exam.id}`, A));
    const esMaths = detail.subjects.find((s: any) => s.classSubject.subject.name === "Maths");
    const esSci = detail.subjects.find((s: any) => s.classSubject.subject.name === "Science");

    // Teachers enter marks only for their own subject; marks are validated against the maximum.
    const TM = { token: mathsT.token, school: schoolId };
    const TS = { token: sciT.token, school: schoolId };
    const marks = (rows: [string, number | null][]) => ({ marks: rows.map(([studentId, m]) => ({ studentId, marks: m })) });
    const sheet = expectOk(await api("GET", `/exams/${exam.id}/subjects/${esMaths.id}/marks`, TM));
    assert.equal(sheet.students.length, 3);
    assert.equal(sheet.students.every((s: any) => !s.entered), true);
    assert.equal((await api("PUT", `/exams/${exam.id}/subjects/${esMaths.id}/marks`, { ...TS, body: marks([[asha.id, 50]]) })).status, 403);
    assert.equal((await api("PUT", `/exams/${exam.id}/subjects/${esMaths.id}/marks`, { ...TM, body: marks([[asha.id, 101]]) })).status, 400);
    assert.equal((await api("POST", `/exams/${exam.id}/publish`, TM)).status, 403);
    expectOk(await api("PUT", `/exams/${exam.id}/subjects/${esMaths.id}/marks`, { ...TM, body: marks([[asha.id, 90], [bikash.id, 70], [chandra.id, 35]]) }));
    expectOk(await api("PUT", `/exams/${exam.id}/subjects/${esSci.id}/marks`, { ...TS, body: marks([[asha.id, 80], [bikash.id, 70]]) }));

    // Publishing needs every mark (absent must be entered explicitly as null).
    const blocked = await api("POST", `/exams/${exam.id}/publish`, A);
    assert.equal(blocked.status, 400);
    assert.match(blocked.body.error.message, /Science \(1\)/);
    expectOk(await api("PUT", `/exams/${exam.id}/subjects/${esSci.id}/marks`, { ...TS, body: marks([[chandra.id, null]]) }));
    // A correction is audited with old and new values.
    expectOk(await api("PUT", `/exams/${exam.id}/subjects/${esSci.id}/marks`, { ...TS, body: marks([[bikash.id, 72]]) }));
    const audit = expectOk(await api("GET", "/audit-logs", { ...A, headers: {} }));
    const change = audit.find((l: any) => l.action === "exam_mark.update");
    assert.deepEqual([change.oldValues.marks, change.newValues.marks], [70, 72]);

    // The class teacher (Maths here) writes remarks and conduct; the Science teacher can read them but not write.
    expectOk(await api("PATCH", `/academic/sections/${section.id}`, { ...A, body: { classTeacherId: tMaths.id } }));
    const remarks = expectOk(await api("GET", `/exams/${exam.id}/remarks?sectionId=${section.id}`, TM));
    assert.deepEqual([remarks.canEdit, remarks.students.length], [true, 3]);
    assert.equal(expectOk(await api("GET", `/exams/${exam.id}/remarks?sectionId=${section.id}`, TS)).canEdit, false);
    const remarkBody = { sectionId: section.id, remarks: [{ studentId: asha.id, remark: "Attentive and kind.", conduct: "Excellent" }] };
    assert.equal((await api("PUT", `/exams/${exam.id}/remarks`, { ...TS, body: remarkBody })).status, 403);
    assert.equal((await api("PUT", `/exams/${exam.id}/remarks`, { ...TM, body: { ...remarkBody, remarks: [{ studentId: asha.id, conduct: "Great" }] } })).status, 400);
    expectOk(await api("PUT", `/exams/${exam.id}/remarks`, { ...TM, body: remarkBody }));
    assert.equal((await api("GET", `/exams/${exam.id}/remarks?sectionId=${section.id}`, G)).status, 403, "families see only their own, on the card");

    // Before publishing, the family sees nothing; staff see the draft.
    assert.deepEqual(expectOk(await api("GET", `/students/${asha.id}/results`, G)), []);
    assert.equal(expectOk(await api("GET", `/students/${asha.id}/results`, A))[0].exam.publishedAt, null);
    const pdfPath = `/students/${asha.id}/results/${exam.id}/pdf`;
    assert.equal((await api("GET", pdfPath, G)).status, 404);
    const draftPdf = await api("GET", pdfPath, A); // staff may preview the draft
    assert.equal(draftPdf.status, 200);

    // A publish committing while marks are being saved wins: the save waits on the exam row, then refuses.
    const raced = await racedAgainst(
      (tx) => tx.exam.update({ where: { id: exam.id }, data: { publishedAt: new Date() } }),
      () => api("PUT", `/exams/${exam.id}/subjects/${esMaths.id}/marks`, { ...TM, body: marks([[asha.id, 99]]) })
    );
    assert.equal(raced.status, 409);
    await prisma.exam.update({ where: { id: exam.id }, data: { publishedAt: null } }); // back to draft for the real publish

    const published = expectOk(await api("POST", `/exams/${exam.id}/publish`, A));
    assert.ok(published.publishedAt);
    assert.equal((await api("POST", `/exams/${exam.id}/publish`, A)).status, 409);
    assert.equal((await api("PUT", `/exams/${exam.id}/subjects/${esMaths.id}/marks`, { ...TM, body: marks([[asha.id, 100]]) })).status, 409);
    assert.equal((await api("DELETE", `/exams/${exam.id}`, A)).status, 409);

    // Section result sheet: totals, bands, ranks; the absent student fails.
    const results = expectOk(await api("GET", `/exams/${exam.id}/results?sectionId=${section.id}`, A));
    assert.deepEqual(
      results.students.map((r: any) => [r.student.name, r.total, r.percent, r.band, r.rank, r.passed]),
      [["Asha Rai", 170, 85, "A", 1, true], ["Bikash Shah", 142, 71, "B", 2, true], ["Chandra KC", 35, 17.5, "NG", 3, false]]
    );

    // The guardian is notified and sees the published report card, with rank in class.
    await drainOutbox();
    const inbox = expectOk(await api("GET", "/notifications", G));
    assert.equal(inbox.filter((n: any) => n.type === "exam.published").length, 1);
    const [card] = expectOk(await api("GET", `/students/${asha.id}/results`, G));
    assert.equal(card.exam.name, "Mid-term");
    assert.deepEqual([card.total, card.max, card.percent, card.band, card.rank, card.outOf, card.passed], [170, 200, 85, "A", 1, 3, true]);
    assert.deepEqual(card.subjects.map((s: any) => [s.name, s.marks, s.band]), [["Maths", 90, "A"], ["Science", 80, "A"]]);
    assert.deepEqual([card.conduct, card.classTeacherRemark], ["Excellent", "Attentive and kind."]);
    assert.equal((await api("PUT", `/exams/${exam.id}/remarks`, { ...TM, body: remarkBody })).status, 409, "locked once published");
    // ...and downloads it as a PDF.
    const pdf = await api("GET", pdfPath, G);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get("content-type"), "application/pdf");
    assert.equal(pdf.headers.get("content-disposition"), 'attachment; filename="report-card-asha-rai-mid-term.pdf"');
    assert.equal(pdf.headers.get("cache-control"), "private, no-store");
    assert.ok(pdf.body.startsWith("%PDF-") && pdf.body.trimEnd().endsWith("%%EOF"));
    assert.equal(pdf.body.match(/\/Type \/Page\b/g)?.length, 1);
    // ...but never another family's.
    assert.equal((await api("GET", `/students/${bikash.id}/results`, G)).status, 404);
    assert.equal((await api("GET", `/students/${bikash.id}/results/${exam.id}/pdf`, G)).status, 404);
  });
});
