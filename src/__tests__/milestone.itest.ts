/**
 * Milestone 1 (ROADMAP): admin creates academic year -> grade 8 -> section A -> teacher ->
 * student -> enrolls student; teacher logs in and sees section 8A and their timetable.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, registerUser, startServer, stopServer, uniqueEmail } from "./helpers.js";

describe("Milestone 1: school setup to teacher view", () => {
  before(startServer);
  after(stopServer);

  it("runs the full admin -> teacher flow", async () => {
    const { admin, schoolId } = await createSchool("Lincoln Academy");
    const A = { token: admin.token, school: schoolId };

    // School + roles
    const me = expectOk(await api("GET", "/auth/me", { token: admin.token }));
    assert.equal(me.roles[0].role, "SCHOOL_ADMIN");
    assert.ok(me.roles[0].permissions.includes("student.create"));

    // Academic year (date-only input accepted) + term
    const year = expectOk(
      await api("POST", "/academic/years", {
        ...A,
        body: { name: "2026-2027", startDate: "2026-04-01", endDate: "2027-03-31", isCurrent: true },
      }),
      201
    );
    expectOk(
      await api("POST", `/academic/years/${year.id}/terms`, {
        ...A,
        body: { name: "Term 1", startDate: "2026-04-01", endDate: "2026-08-31" },
      }),
      201
    );
    assert.equal(expectOk(await api("GET", "/academic/years/current", A)).id, year.id);

    // Grade 8, room, section A, subject
    const grade = expectOk(await api("POST", "/academic/grades", { ...A, body: { name: "Grade 8", level: 8 } }), 201);
    const room = expectOk(await api("POST", "/academic/rooms", { ...A, body: { name: "R-101", capacity: 40 } }), 201);
    const subject = expectOk(
      await api("POST", "/academic/subjects", { ...A, body: { name: "Mathematics", code: " math8 " } }),
      201
    );
    assert.equal(subject.code, "MATH8", "validator transforms are applied");

    // Teacher: registers, admin onboards them by email in one call (TEACHER role granted)
    const teacherUser = await registerUser(uniqueEmail("teacher"));
    const teacher = expectOk(
      await api("POST", "/teachers", {
        ...A,
        body: { email: teacherUser.email, employeeId: "T-001", designation: "Math Teacher" },
      }),
      201
    );

    const section = expectOk(
      await api("POST", "/academic/sections", {
        ...A,
        body: { gradeId: grade.id, academicYearId: year.id, name: "A", capacity: 30, classTeacherId: teacher.id, roomId: room.id },
      }),
      201
    );
    const classSubject = expectOk(
      await api("POST", `/academic/sections/${section.id}/subjects`, {
        ...A,
        body: { subjectId: subject.id, teacherId: teacher.id },
      }),
      201
    );

    // Period + timetable entry
    const period = expectOk(
      await api("POST", "/academic/periods", {
        ...A,
        body: { name: "Period 1", startTime: "09:00", endTime: "09:45", sortOrder: 1 },
      }),
      201
    );
    expectOk(
      await api("POST", "/academic/timetable", {
        ...A,
        body: { classSubjectId: classSubject.id, dayOfWeek: "MONDAY", periodId: period.id, roomId: room.id },
      }),
      201
    );

    // Admission: student + enrollment + new guardian in one transaction
    const student = expectOk(
      await api("POST", "/students", {
        ...A,
        body: {
          firstName: "Asha",
          lastName: "Rai",
          admissionNumber: "ADM-0001",
          gender: "FEMALE",
          dateOfBirth: "2013-05-10",
          enrollment: { sectionId: section.id, rollNumber: "1" },
          guardians: [
            {
              relationship: "Mother",
              isPrimary: true,
              guardian: { firstName: "Mina", lastName: "Rai", phone: "+977 9800000000" },
            },
          ],
        },
      }),
      201
    );
    assert.equal(student.enrollments.length, 1);
    assert.equal(student.enrollments[0].section.id, section.id);
    assert.equal(student.guardians[0].guardian.firstName, "Mina");
    assert.equal(student.guardians[0].isPrimary, true);

    // Roster
    const roster = await api("GET", `/enrollments?sectionId=${section.id}`, A);
    assert.equal(expectOk(roster).length, 1);
    assert.equal(roster.body.meta.total, 1);

    // Teacher logs in and sees section 8A + Monday timetable
    const login = expectOk(
      await api("POST", "/auth/login", { body: { email: teacherUser.email.toUpperCase(), password: "Password123!" } })
    );
    const T = { token: login.accessToken, school: schoolId };

    const mySections = expectOk(await api("GET", "/teachers/me/sections", T));
    assert.equal(mySections.length, 1);
    assert.equal(mySections[0].grade.name, "Grade 8");
    assert.equal(mySections[0].name, "A");
    assert.equal(mySections[0]._count.enrollments, 1);

    const myMonday = expectOk(await api("GET", "/academic/timetable/me?dayOfWeek=MONDAY", T));
    assert.equal(myMonday.length, 1);
    assert.equal(myMonday[0].classSubject.subject.name, "Mathematics");
    assert.equal(myMonday[0].startTime, "09:00");

    // Teacher can read students but not create them
    expectOk(await api("GET", `/students/${student.id}`, T));
    assert.equal((await api("POST", "/students", { ...T, body: { firstName: "X", lastName: "Y" } })).status, 403);

    // Audit trail recorded the sensitive writes, with the acting user
    const logs = await api("GET", "/audit-logs?entityType=Student", A);
    const actions = expectOk(logs).map((l: any) => l.action);
    assert.ok(actions.includes("student.create"));
    assert.ok(actions.includes("student.guardian.link"));
    assert.equal(expectOk(logs)[0].actor.email, admin.email);
  });
});
