/**
 * Homework: teacher sets it, the student hands it in, the teacher grades it, the family sees it.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, registerUser, startServer, stopServer, uniqueEmail } from "./helpers.js";
import { drainOutbox } from "../worker/outbox.js";
import { closeQueues } from "../lib/queue.js";

const year = new Date().getUTCFullYear();
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

describe("Assignments", () => {
  before(startServer);
  after(async () => {
    await closeQueues();
    await stopServer();
  });

  it("runs homework from setting to grading, with each role limited to its part", async () => {
    const { admin, schoolId } = await createSchool("Homework");
    const A = { token: admin.token, school: schoolId };
    const post = async (path: string, body: unknown, status = 201) => expectOk(await api("POST", path, { ...A, body }), status);

    const y = await post("/academic/years", { name: `${year}`, startDate: `${year - 1}-01-01`, endDate: `${year + 1}-12-31`, isCurrent: true });
    const grade = await post("/academic/grades", { name: "Grade 7", level: 7 });
    const section = await post("/academic/sections", { gradeId: grade.id, academicYearId: y.id, name: "A" });
    const mathsUser = await registerUser();
    const sciUser = await registerUser();
    const tMaths = await post("/teachers", { email: mathsUser.email });
    const tSci = await post("/teachers", { email: sciUser.email });
    const csMaths = await post(`/academic/sections/${section.id}/subjects`, { subjectId: (await post("/academic/subjects", { name: "Maths" })).id, teacherId: tMaths.id });
    await post(`/academic/sections/${section.id}/subjects`, { subjectId: (await post("/academic/subjects", { name: "Science" })).id, teacherId: tSci.id });

    const parent = await registerUser(uniqueEmail("parent"));
    const pupil = await registerUser(uniqueEmail("pupil"));
    const asha = await post("/students", {
      firstName: "Asha",
      lastName: "Rai",
      enrollment: { sectionId: section.id, rollNumber: "1" },
      guardians: [{ relationship: "Mother", guardian: { firstName: "Mina", lastName: "Rai", email: parent.email } }],
    });
    const bikash = await post("/students", { firstName: "Bikash", lastName: "Shah", enrollment: { sectionId: section.id, rollNumber: "2" } });
    expectOk(await api("POST", `/guardians/${asha.guardians[0].guardian.id}/link-user`, { ...A, body: { email: parent.email } }));
    expectOk(await api("POST", `/students/${asha.id}/link-user`, { ...A, body: { email: pupil.email } }));
    const TM = { token: mathsUser.token, school: schoolId };
    const TS = { token: sciUser.token, school: schoolId };
    const G = { token: parent.token, school: schoolId };
    const S = { token: pupil.token, school: schoolId };

    // Only the subject's teacher (or an admin) sets homework, and teachers only list their own.
    const hw = { classSubjectId: csMaths.id, title: "Fractions worksheet", instructions: "Questions 1-10", dueAt: inDays(2), maxPoints: 10 };
    assert.equal((await api("POST", "/assignments", { ...TS, body: hw })).status, 403);
    const a = expectOk(await api("POST", "/assignments", { ...TM, body: hw }), 201);
    assert.equal(expectOk(await api("GET", "/assignments", TS)).length, 0);
    assert.equal(expectOk(await api("GET", "/assignments", TM)).length, 1);
    assert.equal((await api("GET", `/assignments/${a.id}/submissions`, TS)).status, 403);

    // The student with an account is told in-app.
    await drainOutbox();
    assert.equal(expectOk(await api("GET", "/notifications", S)).filter((n: any) => n.type === "assignment.created").length, 1);

    // Family view; only the student can hand in, and only their own work, with safe links.
    const [todo] = expectOk(await api("GET", `/students/${asha.id}/assignments`, G));
    assert.equal(todo.status, "TODO");
    const path = `/students/${asha.id}/assignments/${a.id}/submission`;
    assert.equal((await api("PUT", path, { ...G, body: { body: "done" } })).status, 403);
    assert.equal((await api("PUT", `/students/${bikash.id}/assignments/${a.id}/submission`, { ...S, body: { body: "not mine" } })).status, 403);
    assert.equal((await api("PUT", path, { ...S, body: { body: "x", link: "javascript:alert(1)" } })).status, 400);
    const handed = expectOk(await api("PUT", path, { ...S, body: { body: "My answers", link: "https://docs.example.com/asha" } }));
    assert.deepEqual([handed.status, handed.submission.late], ["SUBMITTED", false]);

    // Work exists, so the assignment can't be deleted; the roster shows who handed in.
    assert.equal((await api("DELETE", `/assignments/${a.id}`, TM)).status, 409);
    const roster = expectOk(await api("GET", `/assignments/${a.id}/submissions`, TM));
    assert.deepEqual(roster.map((r: any) => [r.student.name, !!r.submission]), [["Asha Rai", true], ["Bikash Shah", false]]);

    // Grading: bounded by maxPoints, nothing to grade without a submission; graded work locks.
    const gradePath = (id: string) => `/assignments/${a.id}/submissions/${id}/grade`;
    const toGrade = async () => expectOk(await api("GET", "/assignments", TM)).find((x: any) => x.id === a.id).toGrade;
    assert.equal(await toGrade(), 1, "Asha's submission waits for marking");
    assert.equal((await api("PUT", gradePath(bikash.id), { ...TM, body: { points: 5 } })).status, 404);
    assert.equal((await api("PUT", gradePath(asha.id), { ...TM, body: { points: 11 } })).status, 400);
    expectOk(await api("PUT", gradePath(asha.id), { ...TM, body: { points: 8, feedback: "Check question 7" } }));
    assert.equal(await toGrade(), 0);
    assert.equal((await api("PUT", path, { ...S, body: { body: "changed" } })).status, 409);
    await drainOutbox();
    assert.equal(expectOk(await api("GET", "/notifications", S)).filter((n: any) => n.type === "submission.graded").length, 1);
    const [graded] = expectOk(await api("GET", `/students/${asha.id}/assignments`, G));
    assert.deepEqual([graded.status, graded.submission.points, graded.submission.feedback], ["GRADED", 8, "Check question 7"]);

    // A regrade is audited with old and new values; maxPoints can't drop below given points.
    expectOk(await api("PUT", gradePath(asha.id), { ...TM, body: { points: 9, feedback: "Fixed" } }));
    const regrade = expectOk(await api("GET", "/audit-logs", A)).find((l: any) => l.action === "submission.regrade");
    assert.deepEqual([regrade.oldValues.points, regrade.newValues.points], [8, 9]);
    assert.equal((await api("PATCH", `/assignments/${a.id}`, { ...TM, body: { maxPoints: 5 } })).status, 409);

    // Past-due homework: late hand-ins are accepted but flagged; no hand-in shows as missing.
    const overdue = expectOk(await api("POST", "/assignments", { ...A, body: { ...hw, title: "Old work", dueAt: inDays(-1), maxPoints: null } }), 201);
    const late = expectOk(await api("PUT", `/students/${asha.id}/assignments/${overdue.id}/submission`, { ...S, body: { body: "Sorry, late" } }));
    assert.equal(late.submission.late, true);
    const bikashView = expectOk(await api("GET", `/students/${bikash.id}/assignments`, A));
    assert.equal(bikashView.find((x: any) => x.id === overdue.id).status, "MISSING");
    const overdueRoster = expectOk(await api("GET", `/assignments/${overdue.id}/submissions`, A));
    assert.deepEqual(overdueRoster.map((r: any) => [r.student.name, r.missing, r.submission?.late ?? null]), [["Asha Rai", false, true], ["Bikash Shah", true, null]]);
    // No points on a feedback-only assignment.
    assert.equal((await api("PUT", `/assignments/${overdue.id}/submissions/${asha.id}/grade`, { ...A, body: { points: 3 } })).status, 400);

    // Other families never see this child's homework.
    assert.equal((await api("GET", `/students/${bikash.id}/assignments`, G)).status, 404);
  });
});
