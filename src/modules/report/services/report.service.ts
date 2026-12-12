/**
 * School-wide analytics. Heavy counting happens in SQL (GROUP BY over indexed date ranges); the
 * rules themselves come from the owning modules so numbers match everywhere else in the app:
 * attendance rate (attendance/rate.ts), results and grade bands (exam service), balances (finance).
 * Raw SQL here is always the tagged-template form, so every value is a bound parameter.
 */
import { AppError } from "../../../utils/AppError.js";
import { prisma } from "../../../lib/prisma.js";
import { attendanceRate, type StatusCounts } from "../../attendance/services/rate.js";
import { getScale, sectionResults } from "../../exam/services/exam.service.js";
import { bandFor } from "../../exam/services/grading.js";
import { collectionReport, outstandingReport } from "../../finance/services/finance.service.js";
import { env } from "../../../config/env.js";
import { localDay } from "../../../utils/localDay.js";

const DAY = 86_400_000;

async function resolveYear(schoolId: string, academicYearId?: string) {
  const year = await prisma.academicYear.findFirst({
    where: { schoolId, ...(academicYearId ? { id: academicYearId } : { isCurrent: true }) },
    select: { id: true, name: true, startDate: true, endDate: true },
  });
  if (!year) throw new AppError("NOT_FOUND", academicYearId ? "Academic year not found." : "No current academic year.", 404);
  return year;
}

/** Fold [key, status, n] rows into per-key status counts. */
function fold<K extends string>(rows: { key: K; status: string; n: number }[]) {
  const m = new Map<K, StatusCounts>();
  for (const r of rows) {
    const c = m.get(r.key) ?? {};
    c[r.status as keyof StatusCounts] = (c[r.status as keyof StatusCounts] ?? 0) + r.n;
    m.set(r.key, c);
  }
  return m;
}

// ─── Attendance ──────────────────────────────────────────────────────────────

/** Attendance rate per week (weeks start Monday), submitted registers only. */
export async function attendanceTrend(schoolId: string, from: string, to: string, sectionId?: string) {
  const rows = await prisma.$queryRaw<{ key: string; status: string; n: number }[]>`
    SELECT to_char(date_trunc('week', s."date"), 'YYYY-MM-DD') AS key, r."status"::text AS status, count(*)::int AS n
    FROM "AttendanceRecord" r JOIN "AttendanceSession" s ON s."id" = r."sessionId"
    WHERE r."schoolId" = ${schoolId} AND s."submittedAt" IS NOT NULL
      AND s."date" BETWEEN ${from}::date AND ${to}::date
      AND (${sectionId ?? null}::text IS NULL OR s."sectionId" = ${sectionId ?? null})
    GROUP BY 1, 2 ORDER BY 1`;
  return [...fold(rows)].map(([weekStart, counts]) => ({ weekStart, counts, rate: attendanceRate(counts) }));
}

/** Rate per section over the range, lowest first. */
export async function sectionAttendance(schoolId: string, from: string, to: string) {
  const rows = await prisma.$queryRaw<{ key: string; status: string; n: number }[]>`
    SELECT s."sectionId" AS key, r."status"::text AS status, count(*)::int AS n
    FROM "AttendanceRecord" r JOIN "AttendanceSession" s ON s."id" = r."sessionId"
    WHERE r."schoolId" = ${schoolId} AND s."submittedAt" IS NOT NULL AND s."date" BETWEEN ${from}::date AND ${to}::date
    GROUP BY 1, 2`;
  const counts = fold(rows);
  const sections = await prisma.section.findMany({
    where: { schoolId, id: { in: [...counts.keys()] } },
    select: { id: true, name: true, grade: { select: { name: true, level: true } } },
  });
  return sections
    .map((s) => ({ section: { id: s.id, name: `${s.grade.name} – ${s.name}` }, counts: counts.get(s.id)!, rate: attendanceRate(counts.get(s.id)!) }))
    .sort((a, b) => (a.rate ?? 101) - (b.rate ?? 101) || a.section.name.localeCompare(b.section.name));
}

/**
 * Early warning: students whose attendance is under the threshold, with enough registers to mean
 * something, plus a guardian to call. Lowest first.
 */
export async function atRiskStudents(schoolId: string, q: { from: string; to: string; threshold: number; minDays: number; sectionId?: string }) {
  const rows = await prisma.$queryRaw<{ key: string; status: string; n: number }[]>`
    SELECT r."studentId" AS key, r."status"::text AS status, count(*)::int AS n
    FROM "AttendanceRecord" r JOIN "AttendanceSession" s ON s."id" = r."sessionId"
    WHERE r."schoolId" = ${schoolId} AND s."submittedAt" IS NOT NULL
      AND s."date" BETWEEN ${q.from}::date AND ${q.to}::date
      AND (${q.sectionId ?? null}::text IS NULL OR s."sectionId" = ${q.sectionId ?? null})
    GROUP BY 1, 2`;
  const flagged = [...fold(rows)]
    .map(([studentId, counts]) => ({ studentId, counts, days: Object.values(counts).reduce((a, b) => a + (b ?? 0), 0), rate: attendanceRate(counts) }))
    .filter((r) => r.days >= q.minDays && r.rate !== null && r.rate < q.threshold);
  if (!flagged.length) return [];

  const students = await prisma.student.findMany({
    where: { schoolId, id: { in: flagged.map((f) => f.studentId) } },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      admissionNumber: true,
      enrollments: { where: { status: "ACTIVE", academicYear: { isCurrent: true } }, take: 1, select: { section: { select: { name: true, grade: { select: { name: true } } } } } },
      guardians: { orderBy: { isPrimary: "desc" }, take: 1, select: { relationship: true, guardian: { select: { firstName: true, lastName: true, phone: true } } } },
    },
  });
  const byId = new Map(students.map((s) => [s.id, s]));
  return flagged
    .map((f) => {
      const s = byId.get(f.studentId)!;
      const e = s.enrollments[0];
      const g = s.guardians[0];
      return {
        student: { id: s.id, name: `${s.firstName} ${s.lastName}`, admissionNumber: s.admissionNumber, className: e ? `${e.section.grade.name} – ${e.section.name}` : null },
        rate: f.rate,
        days: f.days,
        absent: f.counts.ABSENT ?? 0,
        contact: g ? { name: `${g.guardian.firstName} ${g.guardian.lastName}`, relationship: g.relationship, phone: g.guardian.phone } : null,
      };
    })
    .sort((a, b) => a.rate! - b.rate! || a.student.name.localeCompare(b.student.name));
}

// ─── Exams ───────────────────────────────────────────────────────────────────

type SubjectStats = { count: number; sat: number; average: number | null; passRate: number | null; highest: number | null; lowest: number | null };
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Averages are over students who sat (absent excluded); pass rates count absent as a fail. */
function stats(scores: { percent: number | null; passed: boolean }[]): SubjectStats {
  const sat = scores.flatMap((s) => (s.percent === null ? [] : [s.percent]));
  return {
    count: scores.length,
    sat: sat.length,
    average: sat.length ? round1(sat.reduce((a, b) => a + b, 0) / sat.length) : null,
    passRate: scores.length ? round1((scores.filter((s) => s.passed).length / scores.length) * 100) : null,
    highest: sat.length ? Math.max(...sat) : null,
    lowest: sat.length ? Math.min(...sat) : null,
  };
}

export async function examAnalysis(schoolId: string, examId: string) {
  const exam = await prisma.exam.findFirst({ where: { id: examId, schoolId }, select: { id: true, name: true, publishedAt: true } });
  if (!exam) throw new AppError("NOT_FOUND", "Exam not found.", 404);
  const subjects = await prisma.examSubject.findMany({
    where: { examId, schoolId },
    select: {
      id: true,
      maxMarks: true,
      passMarks: true,
      classSubject: { select: { sectionId: true, subject: { select: { name: true } }, section: { select: { name: true, grade: { select: { name: true, level: true } } } } } },
      marks: { select: { marks: true } },
    },
  });

  const perSubject = new Map<string, { percent: number | null; passed: boolean }[]>();
  const perClass = subjects.map((s) => {
    const scores = s.marks.map((m) => ({ percent: m.marks === null ? null : round1((m.marks / s.maxMarks) * 100), passed: m.marks !== null && m.marks >= s.passMarks }));
    const name = s.classSubject.subject.name;
    perSubject.set(name, [...(perSubject.get(name) ?? []), ...scores]);
    const sec = s.classSubject.section;
    return { examSubjectId: s.id, subject: name, className: `${sec.grade.name} – ${sec.name}`, level: sec.grade.level, ...stats(scores) };
  });

  // Overall outcomes per student, from the same result sheets the school publishes.
  const scale = await getScale(schoolId);
  const sectionIds = [...new Set(subjects.map((s) => s.classSubject.sectionId))];
  const sheets = await Promise.all(sectionIds.map((id) => sectionResults(schoolId, examId, id)));
  const complete = sheets.flatMap((sh) => sh.students.filter((st) => st.complete));
  const distribution = new Map<string, number>();
  for (const st of complete) {
    const band = bandFor(st.percent, scale)?.label ?? "No grade";
    distribution.set(band, (distribution.get(band) ?? 0) + 1);
  }
  const percents = complete.flatMap((st) => (st.percent === null ? [] : [st.percent]));

  return {
    exam,
    students: complete.length,
    average: percents.length ? round1(percents.reduce((a, b) => a + b, 0) / percents.length) : null,
    passRate: complete.length ? round1((complete.filter((s) => s.passed).length / complete.length) * 100) : null,
    // Bands in scale order (best first), then the ungraded bucket.
    distribution: [...scale.map((b) => b.label), "No grade"].flatMap((label) => (distribution.has(label) ? [{ band: label, students: distribution.get(label)! }] : [])),
    subjects: [...perSubject].map(([subject, scores]) => ({ subject, ...stats(scores) })).sort((a, b) => a.subject.localeCompare(b.subject)),
    classes: perClass.sort((a, b) => a.level - b.level || a.className.localeCompare(b.className) || a.subject.localeCompare(b.subject)).map(({ level: _level, ...rest }) => rest),
  };
}

// ─── Finance ─────────────────────────────────────────────────────────────────

/** Per month of the year: what was billed (net of adjustments), collected and refunded. */
export async function financeMonthly(schoolId: string, academicYearId: string) {
  await resolveYear(schoolId, academicYearId);
  // float8, not int: a month of paisa overflows int4 past ~Rs 2.15 crore; float8 is exact to 2^53 and arrives as a JS number.
  // Timestamps (issued, adjusted, refunded) are UTC; group them by the school-local month, like collectionReport.
  // receivedAt is already a calendar date, so it is grouped as stored.
  const tz = env.SCHOOL_TZ;
  type Row = { month: string; amount: number };
  const [billed, adjusted, collected, refunded] = await Promise.all([
    prisma.$queryRaw<Row[]>`
      SELECT to_char(date_trunc('month', (i."issuedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}), 'YYYY-MM') AS month, coalesce(sum(it."amount"), 0)::float8 AS amount
      FROM "Invoice" i JOIN "InvoiceItem" it ON it."invoiceId" = i."id"
      WHERE i."schoolId" = ${schoolId} AND i."academicYearId" = ${academicYearId} AND i."voidedAt" IS NULL
      GROUP BY 1`,
    prisma.$queryRaw<Row[]>`
      SELECT to_char(date_trunc('month', (a."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}), 'YYYY-MM') AS month, coalesce(sum(a."amount"), 0)::float8 AS amount
      FROM "InvoiceAdjustment" a JOIN "Invoice" i ON i."id" = a."invoiceId"
      WHERE i."schoolId" = ${schoolId} AND i."academicYearId" = ${academicYearId} AND i."voidedAt" IS NULL
      GROUP BY 1`,
    prisma.$queryRaw<Row[]>`
      SELECT to_char(date_trunc('month', p."receivedAt"), 'YYYY-MM') AS month, coalesce(sum(p."amount"), 0)::float8 AS amount
      FROM "Payment" p JOIN "Invoice" i ON i."id" = p."invoiceId"
      WHERE i."schoolId" = ${schoolId} AND i."academicYearId" = ${academicYearId}
      GROUP BY 1`,
    prisma.$queryRaw<Row[]>`
      SELECT to_char(date_trunc('month', (r."refundedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}), 'YYYY-MM') AS month, coalesce(sum(r."amount"), 0)::float8 AS amount
      FROM "Refund" r JOIN "Payment" p ON p."id" = r."paymentId" JOIN "Invoice" i ON i."id" = p."invoiceId"
      WHERE i."schoolId" = ${schoolId} AND i."academicYearId" = ${academicYearId}
      GROUP BY 1`,
  ]);
  const months = new Map<string, { month: string; billed: number; collected: number; refunded: number }>();
  const at = (m: string) => months.get(m) ?? months.set(m, { month: m, billed: 0, collected: 0, refunded: 0 }).get(m)!;
  for (const r of billed) at(r.month).billed += r.amount;
  for (const r of adjusted) at(r.month).billed += r.amount;
  for (const r of collected) at(r.month).collected += r.amount;
  for (const r of refunded) at(r.month).refunded += r.amount;
  return [...months.values()].sort((a, b) => a.month.localeCompare(b.month)).map((m) => ({ ...m, net: m.collected - m.refunded }));
}

// ─── Overview ────────────────────────────────────────────────────────────────

/** The admin dashboard in one call: people, attendance, results, homework and money. */
export async function overview(schoolId: string, academicYearId?: string, now = new Date()) {
  const year = await resolveYear(schoolId, academicYearId);
  // School-local dates: payments and attendance are stored by the school's calendar day.
  const today = localDay(now);
  const monthAgo = localDay(new Date(now.getTime() - 30 * DAY));
  const monthStart = `${today.slice(0, 8)}01`;

  const [students, teachers, sections, todayRegisters, attendance30, latestExam, homework, money, thisMonth] = await Promise.all([
    prisma.student.count({ where: { schoolId, status: "ACTIVE" } }),
    prisma.teacher.count({ where: { schoolId, isActive: true } }),
    prisma.section.count({ where: { schoolId, academicYearId: year.id } }),
    prisma.attendanceSession.count({ where: { schoolId, date: new Date(`${today}T00:00:00.000Z`), submittedAt: { not: null } } }),
    prisma.$queryRaw<{ status: string; n: number }[]>`
      SELECT r."status"::text AS status, count(*)::int AS n
      FROM "AttendanceRecord" r JOIN "AttendanceSession" s ON s."id" = r."sessionId"
      WHERE r."schoolId" = ${schoolId} AND s."submittedAt" IS NOT NULL AND s."date" BETWEEN ${monthAgo}::date AND ${today}::date
      GROUP BY 1`,
    prisma.exam.findFirst({ where: { schoolId, academicYearId: year.id, publishedAt: { not: null } }, orderBy: { publishedAt: "desc" }, select: { id: true } }),
    homeworkStats(schoolId, new Date(now.getTime() - 30 * DAY), now),
    outstandingReport(schoolId, year.id),
    collectionReport(schoolId, monthStart, today),
  ]);
  // Setup gaps for the dashboard checklist.
  const [subjectsWithoutTeacher, periods, gradeBands] = await Promise.all([
    prisma.classSubject.count({ where: { schoolId, teacherId: null, section: { academicYearId: year.id } } }),
    prisma.period.count({ where: { schoolId } }),
    prisma.gradeBand.count({ where: { schoolId } }),
  ]);
  const counts: StatusCounts = Object.fromEntries(attendance30.map((r) => [r.status, r.n]));
  const exam = latestExam ? await examAnalysis(schoolId, latestExam.id) : null;

  return {
    academicYear: { id: year.id, name: year.name },
    people: { students, teachers, sections },
    setup: { subjectsWithoutTeacher, periods, gradeBands },
    attendance: { last30Days: { rate: attendanceRate(counts), counts }, registersSubmittedToday: todayRegisters, registersExpectedToday: sections },
    exam: exam && { id: exam.exam.id, name: exam.exam.name, publishedAt: exam.exam.publishedAt, students: exam.students, average: exam.average, passRate: exam.passRate },
    homework,
    finance: { billed: money.billed, collected: money.collected, outstanding: money.outstanding, overdue: money.overdue, collectedThisMonth: thisMonth.net },
  };
}

/** Homework due in [from, now]: how much of what was expected got handed in, and on time. */
async function homeworkStats(schoolId: string, from: Date, now: Date) {
  const assignments = await prisma.assignment.findMany({
    where: { schoolId, dueAt: { gte: from, lte: now } },
    select: { dueAt: true, classSubject: { select: { sectionId: true } }, submissions: { select: { submittedAt: true } } },
  });
  const sectionIds = [...new Set(assignments.map((a) => a.classSubject.sectionId))];
  const sizes = new Map(
    (await prisma.enrollment.groupBy({ by: ["sectionId"], where: { schoolId, status: "ACTIVE", sectionId: { in: sectionIds } }, _count: { _all: true } })).map((g) => [g.sectionId, g._count._all])
  );
  let expected = 0, handedIn = 0, onTime = 0;
  for (const a of assignments) {
    expected += sizes.get(a.classSubject.sectionId) ?? 0;
    handedIn += a.submissions.length;
    onTime += a.submissions.filter((s) => s.submittedAt <= a.dueAt).length;
  }
  const pct = (n: number, d: number) => (d ? round1((n / d) * 100) : null);
  return { assignments: assignments.length, expected, handedIn, handInRate: pct(handedIn, expected), onTimeRate: pct(onTime, handedIn) };
}
