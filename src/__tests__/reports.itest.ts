/**
 * Phase J: analytics agree with hand-computed numbers, and exports are complete, safe and audited.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { localDay } from "../utils/localDay.js";
import { api, createSchool, expectOk, registerUser, startServer, stopServer, schoolDay } from "./helpers.js";

const year = new Date().getUTCFullYear();
const daysAgo = (n: number) => localDay(new Date(Date.now() - n * 86_400_000)); // school-local, as the API uses
const csvLines = (body: string) => body.replace(/^﻿/, "").split("\r\n").filter(Boolean);

describe("Reports and analytics", () => {
  before(startServer);
  after(stopServer);

  it("computes the dashboard, attendance, exam and finance analytics and exports CSV", async () => {
    const { admin, schoolId } = await createSchool("Reports");
    const A = { token: admin.token, school: schoolId };
    const post = async (path: string, body: unknown, status = 201) => expectOk(await api("POST", path, { ...A, body }), status);
    const get = async (path: string) => expectOk(await api("GET", path, A));

    const y = await post("/academic/years", { name: `${year}`, startDate: `${year - 1}-01-01`, endDate: `${year + 1}-12-31`, isCurrent: true });
    const grade = await post("/academic/grades", { name: "Grade 3", level: 3 });
    const secA = await post("/academic/sections", { gradeId: grade.id, academicYearId: y.id, name: "A" });
    const secB = await post("/academic/sections", { gradeId: grade.id, academicYearId: y.id, name: "B" });
    const asha = await post("/students", { firstName: "Asha", lastName: "Rai", admissionNumber: "A-1", enrollment: { sectionId: secA.id } });
    const bikash = await post("/students", {
      firstName: "Bikash",
      lastName: "=CMD()", // must come out of the CSV neutralised
      admissionNumber: "A-2",
      enrollment: { sectionId: secA.id },
      guardians: [{ relationship: "Father", isPrimary: true, guardian: { firstName: "Hari", lastName: "Shah", phone: "+977 9800000002" } }],
    });
    const chandra = await post("/students", { firstName: "Chandra", lastName: "KC", admissionNumber: "B-1", enrollment: { sectionId: secB.id } });

    // Attendance. 6A: d3 P,P | d2 P,A | d1 L,A   6B: d3 P
    const mark = async (sectionId: string, d: string, records: [string, string][]) =>
      expectOk(await api("PUT", `/attendance/sections/${sectionId}/${d}`, { ...A, body: { records: records.map(([studentId, status]) => ({ studentId, status })), submit: true } }));
    await mark(secA.id, schoolDay(3), [[asha.id, "PRESENT"], [bikash.id, "PRESENT"]]);
    await mark(secA.id, schoolDay(2), [[asha.id, "PRESENT"], [bikash.id, "ABSENT"]]);
    await mark(secA.id, schoolDay(1), [[asha.id, "LATE"], [bikash.id, "ABSENT"]]);
    await mark(secB.id, schoolDay(3), [[chandra.id, "PRESENT"]]);
    const range = `from=${daysAgo(30)}&to=${daysAgo(0)}`;

    const trend = await get(`/reports/attendance/trend?${range}`);
    const total = trend.reduce((acc: Record<string, number>, w: any) => (Object.entries(w.counts).forEach(([k, n]) => (acc[k] = (acc[k] ?? 0) + (n as number))), acc), {});
    assert.deepEqual(total, { PRESENT: 4, LATE: 1, ABSENT: 2 });
    assert.ok(trend.every((w: any) => /^\d{4}-\d{2}-\d{2}$/.test(w.weekStart) && new Date(`${w.weekStart}T00:00:00Z`).getUTCDay() === 1)); // Mondays
    const sections = await get(`/reports/attendance/sections?${range}`);
    assert.deepEqual(sections.map((s: any) => [s.section.name, s.rate]), [["Grade 3 – A", 66.7], ["Grade 3 – B", 100]]);
    const atRisk = await get(`/reports/attendance/at-risk?${range}&minDays=3`);
    assert.deepEqual(atRisk.map((r: any) => [r.student.name, r.rate, r.days, r.absent, r.contact?.phone]), [["Bikash =CMD()", 33.3, 3, 2, "+977 9800000002"]]);
    assert.equal((await api("GET", `/reports/attendance/at-risk?${range}&threshold=101`, A)).status, 400);
    assert.equal((await api("GET", `/reports/attendance/trend?from=${daysAgo(0)}&to=${daysAgo(1)}`, A)).status, 400);

    // Exam: 3A Maths Asha 90, Bikash absent; 3B Maths Chandra 50. Scale A >= 80, C >= 40.
    expectOk(await api("PUT", "/exams/grading-scale", { ...A, body: { bands: [{ label: "A", minPercent: 80 }, { label: "C", minPercent: 40 }, { label: "NG", minPercent: 0 }] } }));
    const maths = await post("/academic/subjects", { name: "Maths" });
    await post(`/academic/sections/${secA.id}/subjects`, { subjectId: maths.id });
    await post(`/academic/sections/${secB.id}/subjects`, { subjectId: maths.id });
    const exam = await post("/exams", { academicYearId: y.id, name: "Unit test" });
    await post(`/exams/${exam.id}/subjects`, { sectionIds: [secA.id, secB.id], maxMarks: 100, passMarks: 40 });
    const es = expectOk(await api("GET", `/exams/${exam.id}`, A)).subjects;
    const esOf = (sectionId: string) => es.find((s: any) => s.classSubject.section.id === sectionId).id;
    expectOk(await api("PUT", `/exams/${exam.id}/subjects/${esOf(secA.id)}/marks`, { ...A, body: { marks: [{ studentId: asha.id, marks: 90 }, { studentId: bikash.id, marks: null }] } }));
    expectOk(await api("PUT", `/exams/${exam.id}/subjects/${esOf(secB.id)}/marks`, { ...A, body: { marks: [{ studentId: chandra.id, marks: 50 }] } }));
    expectOk(await api("POST", `/exams/${exam.id}/publish`, A));
    const analysis = await get(`/reports/exams/${exam.id}`);
    assert.deepEqual([analysis.students, analysis.average, analysis.passRate], [3, 46.7, 66.7]); // absent counts 0 overall
    assert.deepEqual(analysis.distribution, [{ band: "A", students: 1 }, { band: "C", students: 1 }, { band: "NG", students: 1 }]);
    assert.deepEqual(analysis.subjects, [{ subject: "Maths", count: 3, sat: 2, average: 70, passRate: 66.7, highest: 90, lowest: 50 }]); // absent excluded from the average only
    assert.deepEqual(analysis.classes.map((c: any) => [c.className, c.average, c.passRate]), [["Grade 3 – A", 90, 50], ["Grade 3 – B", 50, 100]]);

    // Homework due yesterday in 3A: Asha hands in late, Bikash not at all.
    const csA = expectOk(await api("GET", `/academic/sections/${secA.id}`, A)).classSubjects[0];
    const hw = await post("/assignments", { classSubjectId: csA.id, title: "Past", instructions: "x", dueAt: new Date(Date.now() + 3_600_000).toISOString() });
    expectOk(await api("PATCH", `/assignments/${hw.id}`, { ...A, body: { dueAt: new Date(Date.now() - 3_600_000).toISOString() } }));
    const pupil = await registerUser();
    expectOk(await api("POST", `/students/${asha.id}/link-user`, { ...A, body: { email: pupil.email } }));
    expectOk(await api("PUT", `/students/${asha.id}/assignments/${hw.id}/submission`, { token: pupil.token, school: schoolId, body: { body: "late work" } }));

    // Finance: Rs 1,500 for each of the 3 students; Asha pays Rs 1,000.
    const cat = await post("/finance/categories", { name: "Tuition" });
    await post("/finance/structures", { academicYearId: y.id, gradeId: grade.id, feeCategoryId: cat.id, label: "Term 1", amount: 150_000 });
    await post("/finance/invoices/generate", { academicYearId: y.id, gradeIds: [grade.id], title: "Term 1", dueDate: daysAgo(-30) });
    const ashaInv = expectOk(await api("GET", `/finance/invoices?academicYearId=${y.id}&search=A-1`, A))[0];
    await post(`/finance/invoices/${ashaInv.id}/payments`, { amount: 100_000, method: "CASH", idempotencyKey: "reports-test-1" });
    const month = localDay().slice(0, 7);
    assert.deepEqual(await get(`/reports/finance/monthly?academicYearId=${y.id}`), [{ month, billed: 450_000, collected: 100_000, refunded: 0, net: 100_000 }]);

    // The dashboard ties it together.
    const o = await get("/reports/overview");
    assert.deepEqual(o.people, { students: 3, teachers: 0, sections: 2 });
    assert.deepEqual([o.attendance.last30Days.rate, o.attendance.registersExpectedToday], [71.4, 2]); // 5 attended of 7
    assert.deepEqual([o.exam.name, o.exam.average, o.exam.passRate], ["Unit test", 46.7, 66.7]);
    assert.deepEqual(o.homework, { assignments: 1, expected: 2, handedIn: 1, handInRate: 50, onTimeRate: 0 });
    assert.deepEqual(o.finance, { billed: 450_000, collected: 100_000, outstanding: 350_000, overdue: 0, collectedThisMonth: 100_000 });

    // Exports: complete, spreadsheet-safe, downloadable, audited.
    const csv = async (path: string) => {
      const r = await api("GET", path, A);
      assert.equal(r.status, 200, `${path}: ${r.status}`);
      assert.equal(r.headers.get("content-type"), "text/csv; charset=utf-8");
      assert.match(r.headers.get("content-disposition") ?? "", /^attachment; filename="[\w-]+\.csv"$/);
      // (The UTF-8 BOM for Excel is sent, but fetch's text() strips it, so it can't be asserted here.)
      return csvLines(r.body);
    };
    const students = await csv("/reports/export/students.csv");
    assert.equal(students.length, 4);
    // The phone gets an apostrophe too: Excel would evaluate "+977 98..." as a formula.
    assert.ok(students.some((l) => l.startsWith("A-2,Bikash,'=CMD(),ACTIVE") && l.includes("Hari Shah,Father,'+977 9800000002")));
    assert.equal((await csv(`/reports/export/attendance.csv?${range}`)).length, 8);
    const results = await csv(`/reports/export/exam-results.csv?examId=${exam.id}`);
    assert.ok(results.includes("Grade 3 – A,Asha Rai,Maths,100,40,90,PASS,90,90,A,1"));
    assert.ok(results.includes("Grade 3 – A,Bikash =CMD(),Maths,100,40,ABSENT,FAIL,0,0,NG,2")); // mid-text "=" is harmless; absent = 0%, the lowest band
    const invoices = await csv(`/reports/export/invoices.csv?academicYearId=${y.id}`);
    assert.equal(invoices.length, 4);
    assert.ok(invoices.some((l) => l.includes(",A-1,Asha Rai,Grade 3 – A,Term 1,1500,1000,500,")));
    const payments = await csv(`/reports/export/payments.csv?${range}`);
    assert.deepEqual(payments.slice(1).map((l) => l.split(",").slice(2, 7)), [["CASH", "", "1000", "0", "1000"]]);
    const exports = expectOk(await api("GET", "/audit-logs", A)).filter((l: any) => l.action === "report.export");
    assert.equal(exports.length, 5);
    assert.equal(exports.find((l: any) => l.entityId === "students").newValues.rows, 3);

    // Analytics are admin-only by default.
    const teacher = await registerUser();
    await post("/teachers", { email: teacher.email });
    const T = { token: teacher.token, school: schoolId };
    assert.equal((await api("GET", "/reports/overview", T)).status, 403);
    assert.equal((await api("GET", "/reports/export/students.csv", T)).status, 403);
    assert.equal((await api("GET", `/reports/exams/${exam.id}`, { token: pupil.token, school: schoolId })).status, 403);
  });
});
