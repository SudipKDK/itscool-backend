import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, registerUser, startServer, stopServer, uniqueEmail, schoolDay } from "./helpers.js";
import { prisma } from "../lib/prisma.js";

const today = schoolDay(); // the latest day with a register (not a Saturday)
const year = new Date().getUTCFullYear();

async function setup() {
  const { admin, schoolId } = await createSchool("Attendance");
  const A = { token: admin.token, school: schoolId };
  const post = async (path: string, body: unknown) => expectOk(await api("POST", path, { ...A, body }), 201);

  const y = await post("/academic/years", { name: `${year}`, startDate: `${year}-01-01`, endDate: `${year}-12-31`, isCurrent: true });
  const grade = await post("/academic/grades", { name: "Grade 5", level: 5 });
  const subject = await post("/academic/subjects", { name: "English" });
  const tUser = await registerUser(uniqueEmail("t"));
  const otherUser = await registerUser(uniqueEmail("t2"));
  const teacher = await post("/teachers", { email: tUser.email });
  const other = await post("/teachers", { email: otherUser.email });
  const mine = await post("/academic/sections", { gradeId: grade.id, academicYearId: y.id, name: "A", classTeacherId: teacher.id });
  const notMine = await post("/academic/sections", { gradeId: grade.id, academicYearId: y.id, name: "B" });
  await post(`/academic/sections/${notMine.id}/subjects`, { subjectId: subject.id });

  const students = [];
  for (const [i, n] of ["Ann", "Ben", "Cal"].entries()) {
    students.push(
      await post("/students", {
        firstName: n,
        lastName: "X",
        enrollment: { sectionId: mine.id, rollNumber: String(i + 1) },
        guardians: [{ relationship: "Mother", isPrimary: true, guardian: { firstName: "Mom", lastName: n, phone: `+97798000000${i}` } }],
      })
    );
  }
  return { A, T: { token: tUser.token, school: schoolId }, O: { token: otherUser.token, school: schoolId }, mine, notMine, students, other, subject };
}

describe("Attendance", () => {
  before(startServer);
  after(stopServer);

  it("the class teacher owns the daily register; no registers on Saturdays, holidays or long after", async () => {
    const s = await setup();
    const [ann, ben, cal] = s.students;
    const all = (status: string) => ({ records: [ann, ben, cal].map((x: any) => ({ studentId: x.id, status })) });
    const put = (who: any, day: string) => api("PUT", `/attendance/sections/${s.mine.id}/${day}`, { ...who, body: all("PRESENT") });

    // A subject teacher of 5A can read its register but not take it; the class teacher can.
    expectOk(await api("POST", `/academic/sections/${s.mine.id}/subjects`, { ...s.A, body: { subjectId: s.subject.id, teacherId: s.other.id } }), 201);
    const asOther = expectOk(await api("GET", `/attendance/sections/${s.mine.id}/${today}`, s.O));
    assert.deepEqual([asOther.canTake, asOther.closedReason], [false, null]);
    assert.equal((await put(s.O, today)).status, 403);
    assert.equal(expectOk(await api("GET", `/attendance/sections/${s.mine.id}/${today}`, s.T)).canTake, true);
    expectOk(await put(s.T, today));

    // Saturday is the weekly holiday; so is any day on the school calendar.
    const sat = new Date(`${today}T00:00:00Z`);
    sat.setUTCDate(sat.getUTCDate() - ((sat.getUTCDay() + 1) % 7 || 7));
    const saturday = sat.toISOString().slice(0, 10);
    if (saturday.startsWith(String(year))) {
      assert.equal((await put(s.A, saturday)).status, 400);
      assert.match(expectOk(await api("GET", `/attendance/sections/${s.mine.id}/${saturday}`, s.T)).closedReason, /Saturday/);
    }
    const holiday = schoolDay(1);
    expectOk(await api("POST", "/schools/current/holidays", { ...s.A, body: { date: holiday, name: "Teej" } }), 201);
    assert.equal((await put(s.T, holiday)).status, 400);

    // Teachers fill in registers up to a week back; older ones are an admin's job.
    const old = schoolDay(10);
    if (old.startsWith(String(year))) {
      assert.equal((await put(s.T, old)).status, 400);
      expectOk(await put(s.A, old));
    }
  });

  it("draft -> submit -> locked -> audited correction, with events and reports", async () => {
    const s = await setup();
    const url = `/attendance/sections/${s.mine.id}/${today}`;

    // Empty register lists the roster
    const empty = expectOk(await api("GET", url, s.T));
    assert.equal(empty.status, "NOT_TAKEN");
    assert.equal(empty.students.length, 3);

    const [ann, ben, cal] = s.students;
    // Draft with two marks
    const draft = expectOk(
      await api("PUT", url, { ...s.T, body: { records: [{ studentId: ann.id, status: "PRESENT" }, { studentId: ben.id, status: "ABSENT" }] } })
    );
    assert.equal(draft.status, "DRAFT");

    // Submitting with someone unmarked is refused
    const incomplete = await api("PUT", url, { ...s.T, body: { records: [], submit: true } });
    assert.equal(incomplete.status, 400);
    assert.match(incomplete.body.error.message, /1 enrolled student/);

    // Complete and submit
    const submitted = expectOk(await api("PUT", url, { ...s.T, body: { records: [{ studentId: cal.id, status: "LATE" }], submit: true } }));
    assert.equal(submitted.status, "SUBMITTED");
    assert.deepEqual(
      submitted.students.map((x: any) => x.status),
      ["PRESENT", "ABSENT", "LATE"]
    );

    // Locked: re-marking refused
    assert.equal((await api("PUT", url, { ...s.T, body: { records: [{ studentId: ann.id, status: "ABSENT" }] } })).status, 409);

    // Correction needs a reason; then it is applied and audited
    assert.equal((await api("PATCH", `${url}/students/${ben.id}`, { ...s.T, body: { status: "EXCUSED" } })).status, 400);
    const corrected = expectOk(
      await api("PATCH", `${url}/students/${ben.id}`, { ...s.T, body: { status: "EXCUSED", reason: "Medical note received" } })
    );
    assert.equal(corrected.students.find((x: any) => x.id === ben.id).status, "EXCUSED");
    const audit = expectOk(await api("GET", "/audit-logs?action=attendance.correct", s.A));
    assert.equal(audit[0].oldValues.status, "ABSENT");
    assert.equal(audit[0].newValues.reason, "Medical note received");

    // Correct Ann to ABSENT -> appears in absentees with a guardian to call
    expectOk(await api("PATCH", `${url}/students/${ann.id}`, { ...s.T, body: { status: "ABSENT", reason: "Left early, marked wrongly" } }));
    const absent = expectOk(await api("GET", `/attendance/reports/absentees?date=${today}`, s.A));
    assert.deepEqual(absent.map((a: any) => a.student.name), ["Ann X"]);
    assert.equal(absent[0].contact.guardian.phone, "+977980000000");

    // Outbox holds the submit-time absentee (Ben) and the corrected one (Ann), plus the submission
    const events = await prisma.outboxEvent.findMany({ orderBy: { createdAt: "asc" } });
    assert.deepEqual(events.map((e) => e.type), ["attendance.submitted", "student.absent", "student.absent"]);
    assert.deepEqual(events.slice(1).map((e) => (e.payload as { studentId: string }).studentId), [ben.id, ann.id]);

    // Daily summary for admins only
    const daily = expectOk(await api("GET", `/attendance/reports/daily?date=${today}`, s.A));
    const row = daily.find((d: any) => d.sectionId === s.mine.id);
    assert.equal(row.status, "SUBMITTED");
    assert.deepEqual(row.counts, { ABSENT: 1, EXCUSED: 1, LATE: 1 });
    assert.equal(daily.find((d: any) => d.sectionId === s.notMine.id).status, "NOT_TAKEN");
    assert.equal((await api("GET", `/attendance/reports/daily?date=${today}`, s.T)).status, 403);

    // Section and student reports (excused does not count against the rate)
    const report = expectOk(await api("GET", `/attendance/reports/sections/${s.mine.id}?from=${year}-01-01&to=${today}`, s.T));
    assert.equal(report.days, 1);
    const byName = Object.fromEntries(report.students.map((x: any) => [x.name, x.rate]));
    assert.deepEqual(byName, { "Ann X": 0, "Ben X": null, "Cal X": 100 });
    assert.deepEqual(report.byDay, [{ date: today, counts: { ABSENT: 1, EXCUSED: 1, LATE: 1 }, rate: 50 }]);
    const history = expectOk(await api("GET", `/attendance/reports/students/${cal.id}?from=${year}-01-01&to=${today}`, s.T));
    assert.deepEqual(history.records, [{ date: today, status: "LATE", remark: null }]);
  });

  it("a student leaving mid-draft doesn't block the register; drafts stay off the absentee list", async () => {
    const s = await setup();
    const url = `/attendance/sections/${s.mine.id}/${today}`;
    const [ann, ben, cal] = s.students;
    expectOk(await api("PUT", url, { ...s.T, body: { records: [ann, ben, cal].map((x) => ({ studentId: x.id, status: "ABSENT" })) } }));
    assert.deepEqual(expectOk(await api("GET", `/attendance/reports/absentees?date=${today}`, s.A)), [], "a draft is not a call list");

    // Cal leaves; the register still shows his draft mark, flagged so clients leave him out.
    expectOk(await api("PATCH", `/students/${cal.id}`, { ...s.A, body: { status: "WITHDRAWN" } }));
    const reg = expectOk(await api("GET", url, s.T));
    assert.deepEqual(reg.students.map((x: any) => [x.firstName, x.enrolled]), [["Ann", true], ["Ben", true], ["Cal", false]]);

    // What RegisterView sends: enrolled rows only. Submitting drops Cal's draft mark.
    const records = reg.students.filter((x: any) => x.enrolled).map((x: any) => ({ studentId: x.id, status: x.firstName === "Ben" ? "ABSENT" : "PRESENT" }));
    const done = expectOk(await api("PUT", url, { ...s.T, body: { records, submit: true } }));
    assert.deepEqual(done.students.map((x: any) => x.firstName), ["Ann", "Ben"]);
    const absent = expectOk(await api("GET", `/attendance/reports/absentees?date=${today}`, s.A));
    assert.deepEqual(absent.map((a: any) => a.student.name), ["Ben X"]);
  });

  it("teachers only take attendance for their own sections; dates are validated", async () => {
    const s = await setup();
    const [ann] = s.students;

    // Other teacher has no link to section A
    assert.equal((await api("GET", `/attendance/sections/${s.mine.id}/${today}`, s.O)).status, 403);
    assert.equal(
      (await api("PUT", `/attendance/sections/${s.mine.id}/${today}`, { ...s.O, body: { records: [{ studentId: ann.id, status: "PRESENT" }] } })).status,
      403
    );
    // Admin can access any section
    expectOk(await api("GET", `/attendance/sections/${s.notMine.id}/${today}`, s.A));

    // Students from another section are rejected
    const wrong = await api("PUT", `/attendance/sections/${s.notMine.id}/${today}`, { ...s.A, body: { records: [{ studentId: ann.id, status: "PRESENT" }] } });
    assert.equal(wrong.status, 400);

    // Future and out-of-year dates, malformed dates
    const future = `${year + 1}-06-01`;
    assert.equal((await api("PUT", `/attendance/sections/${s.mine.id}/${future}`, { ...s.T, body: { records: [] } })).status, 400);
    assert.equal((await api("GET", `/attendance/sections/${s.mine.id}/${year - 1}-06-01`, s.T)).status, 400);
    assert.equal((await api("GET", `/attendance/sections/${s.mine.id}/2026-13-45`, s.T)).status, 400);
    assert.equal(
      (await api("PUT", `/attendance/sections/${s.mine.id}/${today}`, { ...s.T, body: { records: [{ studentId: ann.id, status: "PRESENT" }, { studentId: ann.id, status: "ABSENT" }] } })).status,
      400
    );
  });
});
