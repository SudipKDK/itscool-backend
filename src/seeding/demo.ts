/**
 * Development-only demo data: an admin, a teacher and a populated "Demo Academy".
 * Idempotent: re-running reuses the existing demo users/school. Refuses to run in production.
 *
 *   Admin:    demo.admin@school.test   / DemoPass2026!
 *   Teacher:  demo.teacher@school.test / DemoPass2026!
 *   Guardian: demo.parent@school.test  / DemoPass2026!  (parent of Asha Grade8, with portal access)
 *   Student:  demo.student@school.test / DemoPass2026!  (Asha Grade8 herself)
 *   Platform: demo.superadmin@school.test / DemoPass2026!  (SUPER_ADMIN, no school of its own)
 * Also a draft "Mid-term" exam over both sections with a grading scale, ready for mark entry,
 * a Grade 8 maths homework due in a week, and Term 1 fees (Asha has part-paid).
 */
import { env } from "../config/env.js";
import { prisma } from "../lib/prisma.js";
import { hashPassword } from "../utils/password.js";
import { createSchool } from "../modules/school/services/school.service.js";
import * as academic from "../modules/academic/services/academic.service.js";
import * as classes from "../modules/classes/services/classes.service.js";
import { createTeacherProfile } from "../modules/teacher/services/teacher.service.js";
import { createStudent } from "../modules/student/services/student.service.js";
import { createEntry } from "../modules/timetable/services/timetable.service.js";
import { linkUser } from "../modules/guardian/services/guardian.service.js";
import { linkStudentUser } from "../modules/student/services/student.service.js";
import * as exams from "../modules/exam/services/exam.service.js";
import { createAssignment } from "../modules/assignment/services/assignment.service.js";
import * as finance from "../modules/finance/services/finance.service.js";
import { seedSuperAdmin } from "./rbac.seeding.js";

const PASSWORD = "DemoPass2026!";
const SCHOOL = "Demo Academy";

// Confirmed even when the account already exists: only confirmed accounts can be linked to a school.
async function user(email: string) {
  return prisma.user.upsert({
    where: { email },
    update: { emailVerifiedAt: new Date() },
    create: { email, passwordHash: await hashPassword(PASSWORD), emailVerifiedAt: new Date() },
  });
}

async function main() {
  if (env.NODE_ENV === "production") throw new Error("Refusing to seed demo data in production");

  const admin = await user("demo.admin@school.test");
  const teacherUser = await user("demo.teacher@school.test");
  const parentUser = await user("demo.parent@school.test");

  const existing = await prisma.school.findFirst({ where: { name: SCHOOL, users: { some: { userId: admin.id } } }, select: { id: true } });
  if (existing) {
    await ensurePortalAndExams(existing.id);
    console.log("Demo data already present; portal student and exam ensured.");
    return;
  }

  const { id: schoolId } = await createSchool(SCHOOL, admin.id);
  const year = await academic.createAcademicYear(schoolId, {
    name: "2026-2027",
    startDate: new Date("2026-04-01"),
    endDate: new Date("2027-03-31"),
    isCurrent: true,
  });
  await academic.createTerm(schoolId, year.id, { name: "Term 1", startDate: new Date("2026-04-01"), endDate: new Date("2026-09-30") });
  await academic.createTerm(schoolId, year.id, { name: "Term 2", startDate: new Date("2026-10-01"), endDate: new Date("2027-03-31") });

  const room = await classes.createRoom(schoolId, { name: "R-101", capacity: 40 });
  const periods = [];
  for (const [i, [start, end]] of [["09:00", "09:45"], ["09:50", "10:35"], ["10:40", "11:25"]].entries()) {
    periods.push(await classes.createPeriod(schoolId, { name: `Period ${i + 1}`, startTime: start!, endTime: end!, sortOrder: i + 1, isBreak: false }));
  }
  const math = await academic.createSubject(schoolId, { name: "Mathematics", code: "MATH" });
  const science = await academic.createSubject(schoolId, { name: "Science", code: "SCI" });
  const teacher = await createTeacherProfile(schoolId, { email: teacherUser.email, employeeId: "T-001", designation: "Math Teacher" });

  for (const level of [7, 8]) {
    const grade = await classes.createGrade(schoolId, { name: `Grade ${level}`, level });
    const section = await classes.createSection(schoolId, {
      gradeId: grade.id,
      academicYearId: year.id,
      name: "A",
      capacity: 30,
      classTeacherId: level === 8 ? teacher!.id : null,
      roomId: room.id,
    });
    const csMath = await classes.addClassSubject(schoolId, section.id, { subjectId: math.id, teacherId: teacher!.id });
    await classes.addClassSubject(schoolId, section.id, { subjectId: science.id });
    await createEntry(schoolId, {
      classSubjectId: csMath.id,
      dayOfWeek: level === 8 ? "MONDAY" : "TUESDAY",
      periodId: periods[0]!.id,
      roomId: room.id,
    });
    for (let n = 1; n <= 5; n++) {
      const withPortal = level === 8 && n === 1;
      const student = await createStudent(schoolId, {
        firstName: ["Asha", "Bikash", "Chandra", "Dipa", "Eshan"][n - 1]!,
        lastName: `Grade${level}`,
        admissionNumber: `ADM-${level}${String(n).padStart(3, "0")}`,
        enrollment: { sectionId: section.id, rollNumber: String(n) },
        guardians: [{
          relationship: "Parent",
          isPrimary: true,
          isEmergencyContact: true,
          canPickUp: true,
          guardian: { firstName: "Parent", lastName: `Of ${n}-${level}`, phone: `+977 98000000${level}${n}`, ...(withPortal && { email: parentUser.email }) },
        }],
      });
      if (withPortal) await linkUser(schoolId, student!.guardians[0]!.guardian.id, parentUser.email);
    }
  }
  await ensurePortalAndExams(schoolId);
  console.log(`Demo school created. Sign in as demo.admin@, demo.teacher@, demo.parent@ or demo.student@school.test (password ${PASSWORD}).`);
}

/** Dev-only platform operator; in real deployments use `npm run super-admin -- grant <email>`. */
async function ensureSuperAdmin() {
  const op = await user("demo.superadmin@school.test");
  await seedSuperAdmin();
  const role = await prisma.role.findFirstOrThrow({ where: { schoolId: null, name: "SUPER_ADMIN" }, select: { id: true } });
  await prisma.userRole.upsert({ where: { userId_roleId: { userId: op.id, roleId: role.id } }, update: {}, create: { userId: op.id, roleId: role.id, schoolId: null } });
}

async function ensureFinance(schoolId: string) {
  if (await prisma.feeCategory.count({ where: { schoolId } })) return;
  const year = await prisma.academicYear.findFirst({ where: { schoolId, isCurrent: true }, select: { id: true } });
  if (!year) return;
  const tuition = await finance.createCategory(schoolId, { name: "Tuition" });
  const transport = await finance.createCategory(schoolId, { name: "Transport", description: "School bus" });
  const grades = await prisma.grade.findMany({ where: { schoolId }, select: { id: true, level: true } });
  for (const g of grades) {
    await finance.createStructure(schoolId, { academicYearId: year.id, gradeId: g.id, feeCategoryId: tuition.id, label: "Term 1 tuition", amount: (12_000 + g.level * 500) * 100 });
    await finance.createStructure(schoolId, { academicYearId: year.id, gradeId: g.id, feeCategoryId: transport.id, label: "Term 1 transport", amount: 3_000 * 100 });
  }
  await finance.generateInvoices(schoolId, { academicYearId: year.id, gradeIds: grades.map((g) => g.id), title: "Term 1 fees", dueDate: new Date(Date.now() + 14 * 86_400_000) });
  const asha = await prisma.invoice.findFirst({ where: { schoolId, student: { admissionNumber: "ADM-8001" } }, select: { id: true } });
  if (asha) await finance.recordPayment(schoolId, asha.id, { amount: 10_000 * 100, method: "CASH", idempotencyKey: "demo-asha-term1-cash" });
}

/** Added later than the base demo, so it also runs against an already-seeded demo school. */
async function ensurePortalAndExams(schoolId: string) {
  await ensureFinance(schoolId);
  await ensureSuperAdmin();
  const studentUser = await user("demo.student@school.test");
  const asha = await prisma.student.findFirst({ where: { schoolId, admissionNumber: "ADM-8001" }, select: { id: true, userId: true } });
  if (asha && !asha.userId) await linkStudentUser(schoolId, asha.id, studentUser.email);

  if (!(await exams.getScale(schoolId)).length) {
    await exams.setScale(schoolId, {
      bands: [
        { label: "A", minPercent: 80, remark: "Excellent" },
        { label: "B", minPercent: 60, remark: "Good" },
        { label: "C", minPercent: 40, remark: "Satisfactory" },
        { label: "NG", minPercent: 0, remark: "Not graded" },
      ],
    });
  }
  const year = await prisma.academicYear.findFirst({ where: { schoolId, isCurrent: true }, select: { id: true } });
  if (year && !(await prisma.exam.findFirst({ where: { schoolId, academicYearId: year.id, name: "Mid-term" } }))) {
    const exam = await exams.createExam(schoolId, { academicYearId: year.id, name: "Mid-term" });
    const sections = await prisma.section.findMany({ where: { schoolId, academicYearId: year.id }, select: { id: true } });
    await exams.addSubjects(schoolId, exam.id, { sectionIds: sections.map((x) => x.id), maxMarks: 100, passMarks: 40 });
  }

  const maths8 = await prisma.classSubject.findFirst({
    where: { schoolId, subject: { code: "MATH" }, section: { grade: { level: 8 }, academicYear: { isCurrent: true } } },
    select: { id: true, teacher: { select: { userId: true } } },
  });
  if (maths8?.teacher && !(await prisma.assignment.findFirst({ where: { schoolId, classSubjectId: maths8.id } }))) {
    await createAssignment(schoolId, maths8.teacher.userId, {
      classSubjectId: maths8.id,
      title: "Fractions practice",
      instructions: "Textbook page 42, questions 1-10. Show your working.",
      dueAt: new Date(Date.now() + 7 * 86_400_000),
      maxPoints: 10,
    });
  }
}

main()
  .catch((error: unknown) => {
    console.error("Demo seed failed:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
