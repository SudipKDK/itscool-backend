/**
 * Attendance: one daily register per section. Teachers mark it (draft) and submit it (locks it);
 * after that only corrections with a reason are possible, each recorded in the audit log.
 * Access (ABAC on top of RBAC): school admins any section, teachers only sections they teach.
 */
import { AppError } from "../../../utils/AppError.js";
import { prisma, serializable, type Db } from "../../../lib/prisma.js";
import { publish } from "../../../lib/events.js";
import { SCHOOL_ADMIN } from "../../../config/roles.config.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import { isLinkedToStudent } from "../../student/services/student.service.js";
import { attendanceRate as rate, countBy } from "./rate.js";
import { excusesOn } from "./absence.service.js";
import type { AttendanceStatus } from "../../../generated/prisma/client.js";
import type { CorrectRecordInput, MarkRegisterInput } from "../validators/attendance.validator.js";

// shortcut: repository layer folded in; these queries are attendance-specific.

const DAY_MS = 86_400_000;
const toDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
const toDay = (d: Date) => d.toISOString().slice(0, 10);

// ─── Access ──────────────────────────────────────────────────────────────────

async function isSchoolAdmin(db: Db, schoolId: string, userId: string) {
  return !!(await db.userRole.findFirst({ where: { userId, schoolId, role: { name: SCHOOL_ADMIN } }, select: { id: true } }));
}

const taughtBy = (userId: string) => ({
  OR: [
    { classTeacher: { userId, isActive: true } },
    { classSubjects: { some: { teacher: { userId, isActive: true } } } },
  ],
});

/**
 * Who takes the daily register: its class teacher; a section without one, any of its subject teachers; admins any.
 * Others who teach the section can still read it (and its reports), so two teachers never submit the same day.
 */
async function registerOwner(db: Db, schoolId: string, userId: string, sectionId: string) {
  if (await isSchoolAdmin(db, schoolId, userId)) return true;
  const s = await db.section.findFirst({ where: { id: sectionId, schoolId }, select: { classTeacher: { select: { userId: true, isActive: true } } } });
  if (s?.classTeacher?.isActive) return s.classTeacher.userId === userId;
  return !!(await db.section.findFirst({ where: { id: sectionId, schoolId, ...taughtBy(userId) }, select: { id: true } }));
}

async function assertRegisterOwner(schoolId: string, userId: string, sectionId: string) {
  if (!(await registerOwner(prisma, schoolId, userId, sectionId))) {
    throw new AppError("FORBIDDEN", "Only this section's class teacher takes its daily register. You can view it.", 403);
  }
}

/** Teachers can fill in or correct a register up to this many days back; older ones need an admin. */
export const LATE_REGISTER_DAYS = 7;

/**
 * Why a register can't be taken that day (null when it can): Saturday, a school holiday, or (for teachers) too long ago.
 * shortcut: Saturday is hard-coded as the weekly holiday (Nepal); store weekly off-days per school if that varies.
 */
async function registerClosed(schoolId: string, userId: string, day: string): Promise<string | null> {
  const date = toDate(day);
  if (date.getUTCDay() === 6) return "Saturday is the weekly holiday, so there's no register.";
  const holiday = await prisma.holiday.findUnique({ where: { schoolId_date: { schoolId, date } }, select: { name: true } });
  if (holiday) return `${holiday.name} is a school holiday, so there's no register.`;
  if (Date.now() - date.getTime() > (LATE_REGISTER_DAYS + 1) * DAY_MS && !(await isSchoolAdmin(prisma, schoolId, userId))) {
    return `Registers more than ${LATE_REGISTER_DAYS} days old can only be filled in or corrected by an admin.`;
  }
  return null;
}

/** Admins: any section. Teachers: sections they are class teacher of or teach a subject in. */
export async function assertSectionAccess(schoolId: string, userId: string, sectionId: string, db: Db = prisma) {
  if (await isSchoolAdmin(db, schoolId, userId)) return;
  const teaches = await db.section.findFirst({
    where: { id: sectionId, schoolId, ...taughtBy(userId) },
    select: { id: true },
  });
  if (!teaches) throw new AppError("FORBIDDEN", "You don't have access to this section's register.", 403);
}

async function getSectionForDay(db: Db, schoolId: string, sectionId: string, day: string) {
  const section = await db.section.findFirst({
    where: { id: sectionId, schoolId },
    select: {
      id: true,
      name: true,
      grade: { select: { name: true } },
      academicYear: { select: { id: true, name: true, startDate: true, endDate: true } },
    },
  });
  if (!section) throw new AppError("NOT_FOUND", "Section not found.", 404);
  const date = toDate(day);
  if (date < section.academicYear.startDate || date > section.academicYear.endDate) {
    throw new AppError("BAD_REQUEST", `Date is outside academic year ${section.academicYear.name}.`, 400);
  }
  return { section, date };
}

// shortcut: "future" is judged in UTC with one day of slack for timezones ahead of UTC;
// store a per-school timezone when schools span far-apart zones.
function assertNotFuture(day: string) {
  if (toDate(day).getTime() > Date.now() + DAY_MS) {
    throw new AppError("BAD_REQUEST", "Attendance cannot be taken for a future date.", 400);
  }
}

// ─── Register ────────────────────────────────────────────────────────────────

/** Roster (active enrollments) merged with whatever has been recorded for that day. */
export async function getRegister(schoolId: string, userId: string, sectionId: string, day: string) {
  await assertSectionAccess(schoolId, userId, sectionId);
  const { section, date } = await getSectionForDay(prisma, schoolId, sectionId, day);

  const [roster, session] = await Promise.all([
    prisma.enrollment.findMany({
      where: { schoolId, sectionId, status: "ACTIVE" },
      select: { rollNumber: true, student: { select: { id: true, firstName: true, lastName: true, admissionNumber: true } } },
      orderBy: [{ rollNumber: "asc" }, { student: { lastName: "asc" } }],
    }),
    prisma.attendanceSession.findUnique({
      where: { sectionId_date: { sectionId, date } },
      select: {
        id: true,
        submittedAt: true,
        updatedAt: true,
        records: {
          select: {
            status: true,
            remark: true,
            student: { select: { id: true, firstName: true, lastName: true, admissionNumber: true } },
          },
        },
      },
    }),
  ]);

  const recorded = new Map(session?.records.map((r) => [r.student.id, r]) ?? []);
  const excuses = await excusesOn(schoolId, roster.map((e) => e.student.id), date);
  const students = roster.map((e) => ({
    ...e.student,
    rollNumber: e.rollNumber,
    enrolled: true,
    status: recorded.get(e.student.id)?.status ?? null,
    remark: recorded.get(e.student.id)?.remark ?? null,
    // The family's approved absence request for this day, if any: the register suggests Excused with it.
    excuse: excuses.get(e.student.id) ?? null,
  }));
  // Students recorded that day but no longer actively enrolled still show (history stays truthful),
  // flagged so clients leave them out of saves: markRegister only accepts enrolled students.
  const onRoster = new Set(roster.map((e) => e.student.id));
  for (const r of session?.records ?? []) {
    if (!onRoster.has(r.student.id)) students.push({ ...r.student, rollNumber: null, enrolled: false, status: r.status, remark: r.remark, excuse: null });
  }

  const [canTake, closedReason] = await Promise.all([registerOwner(prisma, schoolId, userId, sectionId), registerClosed(schoolId, userId, day)]);
  return {
    section: { id: section.id, name: section.name, grade: section.grade.name, academicYear: section.academicYear.name },
    date: day,
    // Whether this user may fill it in, and if the day itself is closed, why (the UI shows it read-only).
    canTake,
    closedReason,
    status: !session ? "NOT_TAKEN" : session.submittedAt ? "SUBMITTED" : "DRAFT",
    submittedAt: session?.submittedAt ?? null,
    students,
  };
}


/** Save a draft (any subset of students) or submit (every enrolled student must be marked). */
export async function markRegister(schoolId: string, userId: string, sectionId: string, day: string, input: MarkRegisterInput) {
  assertNotFuture(day);
  await assertSectionAccess(schoolId, userId, sectionId);
  await assertRegisterOwner(schoolId, userId, sectionId);
  const closed = await registerClosed(schoolId, userId, day);
  if (closed) throw new AppError("BAD_REQUEST", closed, 400);

  await serializable(async (tx) => {
    const { date } = await getSectionForDay(tx, schoolId, sectionId, day);

    const existing = await tx.attendanceSession.findUnique({ where: { sectionId_date: { sectionId, date } } });
    if (existing?.submittedAt) {
      throw new AppError("CONFLICT", "Attendance for this day is already submitted; use a correction instead.", 409);
    }

    const enrolled = new Set(
      (
        await tx.enrollment.findMany({ where: { schoolId, sectionId, status: "ACTIVE" }, select: { studentId: true } })
      ).map((e) => e.studentId)
    );
    const stranger = input.records.find((r) => !enrolled.has(r.studentId));
    if (stranger) throw new AppError("BAD_REQUEST", "A student in the register is not enrolled in this section.", 400);

    const session = existing
      ? await tx.attendanceSession.update({ where: { id: existing.id }, data: { takenById: userId } })
      : await tx.attendanceSession.create({ data: { schoolId, sectionId, date, takenById: userId } });

    if (input.records.length) {
      await tx.attendanceRecord.deleteMany({
        where: { sessionId: session.id, studentId: { in: input.records.map((r) => r.studentId) } },
      });
      await tx.attendanceRecord.createMany({
        data: input.records.map((r) => ({ schoolId, sessionId: session.id, studentId: r.studentId, status: r.status, remark: r.remark ?? null })),
      });
    }

    if (!input.submit) return;

    // Draft marks for students who left the section since must not be submitted or notified.
    await tx.attendanceRecord.deleteMany({ where: { sessionId: session.id, studentId: { notIn: [...enrolled] } } });
    const records = await tx.attendanceRecord.findMany({ where: { sessionId: session.id }, select: { studentId: true, status: true } });
    const marked = new Set(records.map((r) => r.studentId));
    const missing = [...enrolled].filter((id) => !marked.has(id)).length;
    if (missing > 0) throw new AppError("BAD_REQUEST", `${missing} enrolled student(s) are not marked yet.`, 400);

    await tx.attendanceSession.update({ where: { id: session.id }, data: { submittedAt: new Date() } });
    const counts = countBy(records.map((r) => r.status));
    await recordAudit(
      { schoolId, action: "attendance.submit", entityType: "AttendanceSession", entityId: session.id, newValues: { date: day, counts } },
      tx
    );
    // Outbox events commit atomically with the register.
    await publish(tx, "attendance.submitted", { schoolId, sectionId, date: day, counts });
    for (const r of records) {
      if (r.status === "ABSENT") await publish(tx, "student.absent", { schoolId, studentId: r.studentId, sectionId, date: day });
    }
  });

  return getRegister(schoolId, userId, sectionId, day);
}

/** Change one student's mark on a submitted register; the reason and old/new values are audited. */
export async function correctRecord(
  schoolId: string,
  userId: string,
  sectionId: string,
  day: string,
  studentId: string,
  input: CorrectRecordInput
) {
  await assertSectionAccess(schoolId, userId, sectionId);
  await assertRegisterOwner(schoolId, userId, sectionId);
  const closed = await registerClosed(schoolId, userId, day);
  if (closed) throw new AppError("BAD_REQUEST", closed, 400);
  const date = toDate(day);

  await serializable(async (tx) => {
    const record = await tx.attendanceRecord.findFirst({
      where: { schoolId, studentId, session: { sectionId, date } },
      include: { session: { select: { submittedAt: true } } },
    });
    if (!record) throw new AppError("NOT_FOUND", "No attendance recorded for this student on that day.", 404);
    if (!record.session.submittedAt) {
      throw new AppError("BAD_REQUEST", "This register is still a draft; edit it directly.", 400);
    }
    await tx.attendanceRecord.update({ where: { id: record.id }, data: { status: input.status, remark: input.remark === undefined ? record.remark : input.remark } });
    await recordAudit(
      {
        schoolId,
        action: "attendance.correct",
        entityType: "AttendanceRecord",
        entityId: record.id,
        oldValues: { status: record.status, remark: record.remark },
        newValues: { status: input.status, remark: input.remark, reason: input.reason, date: day },
      },
      tx
    );
    if (input.status === "ABSENT" && record.status !== "ABSENT") {
      await publish(tx, "student.absent", { schoolId, studentId, sectionId, date: day });
    }
  });

  return getRegister(schoolId, userId, sectionId, day);
}

// ─── Reports ─────────────────────────────────────────────────────────────────

/** Per section for one day: taken or not, and counts by status. Admin dashboard. */
export async function dailySummary(schoolId: string, day: string) {
  const date = toDate(day);
  const sections = await prisma.section.findMany({
    where: { schoolId, academicYear: { startDate: { lte: date }, endDate: { gte: date } } },
    select: {
      id: true,
      name: true,
      grade: { select: { name: true, level: true } },
      _count: { select: { enrollments: { where: { status: "ACTIVE" } } } },
      attendance: { where: { date }, select: { submittedAt: true, records: { select: { status: true } } } },
    },
    orderBy: [{ grade: { level: "asc" } }, { name: "asc" }],
  });
  return sections.map((s) => {
    const session = s.attendance[0];
    return {
      sectionId: s.id,
      section: `${s.grade.name} ${s.name}`,
      enrolled: s._count.enrollments,
      status: !session ? "NOT_TAKEN" : session.submittedAt ? "SUBMITTED" : "DRAFT",
      counts: countBy(session?.records.map((r) => r.status) ?? []),
    };
  });
}

/** Absent students on a day, with a guardian to call. */
export async function absentees(schoolId: string, day: string) {
  const records = await prisma.attendanceRecord.findMany({
    // Submitted registers only, like every other report: a draft may still change.
    where: { schoolId, status: "ABSENT", session: { date: toDate(day), submittedAt: { not: null } } },
    select: {
      remark: true,
      session: { select: { section: { select: { id: true, name: true, grade: { select: { name: true } } } } } },
      student: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          admissionNumber: true,
          guardians: {
            where: { OR: [{ isPrimary: true }, { isEmergencyContact: true }] },
            orderBy: { isPrimary: "desc" },
            take: 1,
            select: { relationship: true, guardian: { select: { firstName: true, lastName: true, phone: true } } },
          },
        },
      },
    },
    orderBy: { student: { lastName: "asc" } },
  });
  return records.map((r) => ({
    student: { id: r.student.id, name: `${r.student.firstName} ${r.student.lastName}`, admissionNumber: r.student.admissionNumber },
    section: { id: r.session.section.id, name: `${r.session.section.grade.name} ${r.session.section.name}` },
    remark: r.remark,
    contact: r.student.guardians[0] ?? null,
  }));
}


/** Per student over a date range for one section (submitted registers only). */
export async function sectionReport(schoolId: string, userId: string, sectionId: string, from: string, to: string) {
  await assertSectionAccess(schoolId, userId, sectionId);
  const grouped = await prisma.attendanceRecord.groupBy({
    by: ["studentId", "status"],
    where: { schoolId, session: { sectionId, submittedAt: { not: null }, date: { gte: toDate(from), lte: toDate(to) } } },
    _count: { _all: true },
  });
  const students = await prisma.student.findMany({
    where: { schoolId, id: { in: [...new Set(grouped.map((g) => g.studentId))] } },
    select: { id: true, firstName: true, lastName: true },
  });
  const days = await prisma.attendanceSession.count({
    where: { schoolId, sectionId, submittedAt: { not: null }, date: { gte: toDate(from), lte: toDate(to) } },
  });
  // Per-day totals for the calendar heatmap: submitted registers only, like everything above.
  const perDay = await prisma.$queryRaw<{ date: string; status: string; n: number }[]>`
    SELECT to_char(s."date", 'YYYY-MM-DD') AS date, r."status"::text AS status, count(*)::int AS n
    FROM "AttendanceRecord" r JOIN "AttendanceSession" s ON s."id" = r."sessionId"
    WHERE r."schoolId" = ${schoolId} AND s."sectionId" = ${sectionId} AND s."submittedAt" IS NOT NULL
      AND s."date" BETWEEN ${toDate(from)} AND ${toDate(to)}
    GROUP BY 1, 2 ORDER BY 1`;
  const byDay = new Map<string, Record<string, number>>();
  for (const row of perDay) byDay.set(row.date, { ...byDay.get(row.date), [row.status]: row.n });
  return {
    from,
    to,
    days,
    byDay: [...byDay].map(([date, counts]) => ({ date, counts, rate: rate(counts) })),
    students: students
      .map((s) => {
        const counts: Record<string, number> = {};
        for (const g of grouped) if (g.studentId === s.id) counts[g.status] = g._count._all;
        return { id: s.id, name: `${s.firstName} ${s.lastName}`, counts, rate: rate(counts) };
      })
      .sort((a, b) => (a.rate ?? 101) - (b.rate ?? 101)),
  };
}

/** One student's attendance history over a range. */
export async function studentReport(schoolId: string, userId: string, studentId: string, from: string, to: string) {
  const enrollments = await prisma.enrollment.findMany({ where: { schoolId, studentId }, select: { sectionId: true } });
  if (!enrollments.length) throw new AppError("NOT_FOUND", "Student has no enrollment in this school.", 404);

  // Teachers see only the records taken in sections they teach.
  // The student themself and their guardians see every record, like admins.
  let sectionIds: string[] | undefined;
  if (!(await isSchoolAdmin(prisma, schoolId, userId)) && !(await isLinkedToStudent(schoolId, userId, studentId))) {
    const taught = await prisma.section.findMany({
      where: { schoolId, id: { in: enrollments.map((e) => e.sectionId) }, ...taughtBy(userId) },
      select: { id: true },
    });
    if (!taught.length) throw new AppError("FORBIDDEN", "You don't have access to this student's attendance.", 403);
    sectionIds = taught.map((s) => s.id);
  }

  const records = await prisma.attendanceRecord.findMany({
    where: {
      schoolId,
      studentId,
      session: {
        submittedAt: { not: null },
        date: { gte: toDate(from), lte: toDate(to) },
        ...(sectionIds && { sectionId: { in: sectionIds } }),
      },
    },
    select: { status: true, remark: true, session: { select: { date: true } } },
    orderBy: { session: { date: "desc" } },
  });
  const counts = countBy(records.map((r) => r.status));
  return {
    from,
    to,
    counts,
    rate: rate(counts),
    records: records.map((r) => ({ date: toDay(r.session.date), status: r.status, remark: r.remark })),
  };
}
