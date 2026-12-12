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
    const resaved = expectOk(await api("PUT", path, { ...S, body: { body: "My answers", link: "https://docs.example.com/asha" } }));
    assert.equal(resaved.submission.submittedAt, handed.submission.submittedAt, "an unchanged re-save keeps the hand-in time");
    await drainOutbox();
    const handIns = expectOk(await api("GET", "/notifications", TM)).filter((n: any) => n.type === "submission.received");
    assert.deepEqual(handIns.map((n: any) => n.body), ["Asha Rai handed in their work."], "the teacher hears once; an unchanged re-save is silent");
    assert.equal(expectOk(await api("GET", "/notifications", TS)).filter((n: any) => n.type === "submission.received").length, 0);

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

    // Returned for changes: the grade clears, the student is told and can hand in again.
    assert.equal((await api("POST", `/assignments/${a.id}/submissions/${asha.id}/return`, { ...TS, body: { note: "x" } })).status, 403);
    expectOk(await api("POST", `/assignments/${a.id}/submissions/${asha.id}/return`, { ...TM, body: { note: "Show your working for Q7" } }));
    await drainOutbox();
    const returned = expectOk(await api("GET", "/notifications", S)).find((n: any) => n.type === "submission.returned");
    assert.equal(returned.body, "Your teacher says: Show your working for Q7");
    expectOk(await api("PUT", path, { ...S, body: { body: "My answers, with working" } }));
    expectOk(await api("PUT", gradePath(asha.id), { ...TM, body: { points: 10, feedback: "Great" } }));

    // Past-due homework: late hand-ins are accepted but flagged; no hand-in shows as missing.
    // New homework can't be due in the past, but an existing one can be moved back (e.g. to record a missed deadline).
    assert.equal((await api("POST", "/assignments", { ...A, body: { ...hw, title: "Old work", dueAt: inDays(-1) } })).status, 400);
    const overdue = expectOk(await api("POST", "/assignments", { ...A, body: { ...hw, title: "Old work", maxPoints: null } }), 201);
    expectOk(await api("PATCH", `/assignments/${overdue.id}`, { ...A, body: { dueAt: inDays(-1) } }));
    const late = expectOk(await api("PUT", `/students/${asha.id}/assignments/${overdue.id}/submission`, { ...S, body: { body: "Sorry, late" } }));
    assert.equal(late.submission.late, true);
    const bikashView = expectOk(await api("GET", `/students/${bikash.id}/assignments`, A));
    assert.equal(bikashView.find((x: any) => x.id === overdue.id).status, "MISSING");
    const overdueRoster = expectOk(await api("GET", `/assignments/${overdue.id}/submissions`, A));
    assert.deepEqual(overdueRoster.map((r: any) => [r.student.name, r.missing, r.submission?.late ?? null]), [["Asha Rai", false, true], ["Bikash Shah", true, null]]);
    // No points on a feedback-only assignment.
    assert.equal((await api("PUT", `/assignments/${overdue.id}/submissions/${asha.id}/grade`, { ...A, body: { points: 3 } })).status, 400);

    // Paper and missing work: a paper hand-in is recorded and graded at once; after the due date the rest get zero.
    const paperHw = expectOk(await api("POST", "/assignments", { ...TM, body: { ...hw, title: "Paper quiz" } }), 201);
    assert.equal((await api("POST", `/assignments/${paperHw.id}/submissions/missing`, TM)).status, 400, "not due yet");
    assert.equal((await api("PUT", `/assignments/${paperHw.id}/submissions/${bikash.id}/grade`, { ...TM, body: { points: 7 } })).status, 404, "nothing handed in");
    expectOk(await api("PUT", `/assignments/${paperHw.id}/submissions/${bikash.id}/grade`, { ...TM, body: { points: 7, onPaper: true } }));
    expectOk(await api("PATCH", `/assignments/${paperHw.id}`, { ...A, body: { dueAt: inDays(-1) } }));
    assert.equal((await api("POST", `/assignments/${paperHw.id}/submissions/missing`, TS)).status, 403);
    assert.deepEqual(expectOk(await api("POST", `/assignments/${paperHw.id}/submissions/missing`, TM)), { marked: 1 });
    const paperRoster = expectOk(await api("GET", `/assignments/${paperHw.id}/submissions`, TM));
    assert.deepEqual(paperRoster.map((r: any) => [r.student.name, r.missing, r.submission.kind, r.submission.points]), [["Asha Rai", true, "MISSING", 0], ["Bikash Shah", false, "PAPER", 7]]);
    assert.equal(expectOk(await api("GET", `/students/${asha.id}/assignments`, S)).find((x: any) => x.id === paperHw.id).status, "MISSING");
    assert.deepEqual(expectOk(await api("POST", `/assignments/${paperHw.id}/submissions/missing`, TM)), { marked: 0 }, "nobody twice");
    // Returned, the student can still hand it in late, and it counts as handed in.
    expectOk(await api("POST", `/assignments/${paperHw.id}/submissions/${asha.id}/return`, { ...TM, body: { note: "Hand it in by Friday" } }));
    expectOk(await api("PUT", `/students/${asha.id}/assignments/${paperHw.id}/submission`, { ...S, body: { body: "Here it is" } }));
    assert.equal(expectOk(await api("GET", `/students/${asha.id}/assignments`, S)).find((x: any) => x.id === paperHw.id).status, "SUBMITTED");

    // Other families never see this child's homework.
    assert.equal((await api("GET", `/students/${bikash.id}/assignments`, G)).status, 404);
    // Teachers keep their own name, phone and qualifications up to date, but not their employment details.
    const meBody = { firstName: "Ram", lastName: "Thapa", phone: "+977 9800000009", qualifications: "M.Ed. Mathematics", employeeId: "HACK-1" };
    const me = expectOk(await api("PATCH", "/teachers/me", { ...TM, body: meBody }));
    assert.deepEqual([me.firstName, me.phone, me.qualifications, me.employeeId], ["Ram", "+977 9800000009", "M.Ed. Mathematics", null]);
    assert.equal((await api("PATCH", "/teachers/me", { ...TM, body: { phone: "call me" } })).status, 400);
    assert.equal((await api("PATCH", "/teachers/me", { ...S, body: { firstName: "X" } })).status, 404, "students have no teacher profile");

    // One homework for several sections: all of them, or none if any is someone else's class.
    const sectionB = await post("/academic/sections", { gradeId: grade.id, academicYearId: y.id, name: "B" });
    const mathsB = await post(`/academic/sections/${sectionB.id}/subjects`, { subjectId: csMaths.subjectId, teacherId: tMaths.id });
    const sciB = await post(`/academic/sections/${sectionB.id}/subjects`, { subjectId: (await api("GET", "/academic/subjects", A)).body.data.find((x: any) => x.name === "Science").id, teacherId: tSci.id });
    const before = expectOk(await api("GET", "/assignments", TM)).length;
    assert.equal((await api("POST", "/assignments", { ...TM, body: { ...hw, title: "Both", alsoClassSubjectIds: [mathsB.id, sciB.id] } })).status, 403);
    assert.equal(expectOk(await api("GET", "/assignments", TM)).length, before);
    assert.equal(expectOk(await api("POST", "/assignments", { ...TM, body: { ...hw, title: "Both", alsoClassSubjectIds: [mathsB.id] } }), 201).sectionsAssigned, 2);
    assert.equal(expectOk(await api("GET", "/assignments", TM)).length, before + 2);
  });
});
