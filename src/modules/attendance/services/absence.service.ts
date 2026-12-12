/**
 * Absence requests: a family says their child will be (or was) away and why. The class teacher of the
 * child's current section (or an admin) approves or declines it; approved days show in the register as
 * a suggested Excused with the reason. Each step notifies the other side in-app through the outbox.
 */
import { AppError } from "../../../utils/AppError.js";
import { prisma } from "../../../lib/prisma.js";
import { publish } from "../../../lib/events.js";
import { SCHOOL_ADMIN } from "../../../config/roles.config.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import type { Prisma } from "../../../generated/prisma/client.js";

const MAX_DAYS = 60; // longer absences are a conversation with the office, not a form
const MAX_PAST_DAYS = 30;
const DAY_MS = 86_400_000;

const isAdmin = async (schoolId: string, userId: string) =>
  !!(await prisma.userRole.findFirst({ where: { userId, schoolId, role: { name: SCHOOL_ADMIN } }, select: { id: true } }));

/** Students whose current class this user is class teacher of. */
const classTeacherOf = (userId: string): Prisma.StudentWhereInput => ({
  enrollments: { some: { status: "ACTIVE", academicYear: { isCurrent: true }, section: { classTeacher: { userId, isActive: true } } } },
});

const select = {
  id: true,
  fromDate: true,
  toDate: true,
  reason: true,
  status: true,
  decidedAt: true,
  decisionNote: true,
  createdAt: true,
  student: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      enrollments: { where: { status: "ACTIVE" }, take: 1, orderBy: { enrolledAt: "desc" }, select: { section: { select: { id: true, name: true, grade: { select: { name: true } } } } } },
    },
  },
  guardian: { select: { id: true, firstName: true, lastName: true } },
} satisfies Prisma.AbsenceRequestSelect;

const view = (r: Prisma.AbsenceRequestGetPayload<{ select: typeof select }>) => {
  const sec = r.student.enrollments[0]?.section;
  return {
    id: r.id,
    fromDate: r.fromDate.toISOString().slice(0, 10),
    toDate: r.toDate.toISOString().slice(0, 10),
    reason: r.reason,
    status: r.status,
    decidedAt: r.decidedAt,
    decisionNote: r.decisionNote,
    createdAt: r.createdAt,
    student: { id: r.student.id, name: `${r.student.firstName} ${r.student.lastName}`, className: sec ? `${sec.grade.name} – ${sec.name}` : null },
    guardian: { id: r.guardian.id, name: `${r.guardian.firstName} ${r.guardian.lastName}` },
  };
};

export async function createRequest(schoolId: string, userId: string, data: { studentId: string; fromDate: string; toDate: string; reason: string }) {
  const link = await prisma.studentGuardian.findFirst({
    where: { schoolId, studentId: data.studentId, guardian: { userId } },
    select: { guardianId: true },
  });
  if (!link) throw new AppError("NOT_FOUND", "Student not found.", 404); // not their child: no hint it exists
  const from = new Date(data.fromDate);
  const to = new Date(data.toDate);
  if ((to.getTime() - from.getTime()) / DAY_MS + 1 > MAX_DAYS) throw new AppError("BAD_REQUEST", `At most ${MAX_DAYS} days at a time. For longer, please talk to the school office.`, 400);
  const today = new Date(new Date().toISOString().slice(0, 10));
  if (from.getTime() < today.getTime() - MAX_PAST_DAYS * DAY_MS) throw new AppError("BAD_REQUEST", `Requests can go back at most ${MAX_PAST_DAYS} days.`, 400);

  return prisma.$transaction(async (tx) => {
    const r = await tx.absenceRequest.create({
      data: { schoolId, studentId: data.studentId, guardianId: link.guardianId, fromDate: from, toDate: to, reason: data.reason },
      select,
    });
    await publish(tx, "absence.requested", { schoolId, requestId: r.id });
    return view(r);
  });
}

/** Families: their own requests. Class teachers: their class's. Admins: all. Newest first. */
export async function listRequests(schoolId: string, userId: string, status?: "PENDING" | "APPROVED" | "DECLINED") {
  const admin = await isAdmin(schoolId, userId);
  const where: Prisma.AbsenceRequestWhereInput = admin
    ? { schoolId }
    : { schoolId, OR: [{ guardian: { userId } }, { student: classTeacherOf(userId) }] };
  // shortcut: capped at 200 rows, no paging; add paging if a school keeps more open at once.
  const rows = await prisma.absenceRequest.findMany({ where: { ...where, ...(status && { status }) }, select, orderBy: [{ createdAt: "desc" }], take: 200 });
  return rows.map(view);
}

export async function decideRequest(schoolId: string, userId: string, id: string, { approve, note }: { approve: boolean; note?: string | null }) {
  const admin = await isAdmin(schoolId, userId);
  const r = await prisma.absenceRequest.findFirst({ where: { id, schoolId, ...(!admin && { student: classTeacherOf(userId) }) }, select: { id: true, status: true } });
  if (!r) throw new AppError("NOT_FOUND", "Request not found.", 404);
  return prisma.$transaction(async (tx) => {
    // Conditional update: two people deciding at once can't both win.
    const done = await tx.absenceRequest.updateMany({
      where: { id, status: "PENDING" },
      data: { status: approve ? "APPROVED" : "DECLINED", decidedById: userId, decidedAt: new Date(), decisionNote: note ?? null },
    });
    if (!done.count) throw new AppError("CONFLICT", "This request has already been answered.", 409);
    await publish(tx, "absence.decided", { schoolId, requestId: id });
    await recordAudit({ schoolId, action: approve ? "absence.approve" : "absence.decline", entityType: "AbsenceRequest", entityId: id, newValues: { note: note ?? null } }, tx);
    return view(await tx.absenceRequest.findUniqueOrThrow({ where: { id }, select }));
  });
}

/** Approved absences covering a day, by student: for the register. */
export async function excusesOn(schoolId: string, studentIds: string[], date: Date) {
  const rows = await prisma.absenceRequest.findMany({
    where: { schoolId, studentId: { in: studentIds }, status: "APPROVED", fromDate: { lte: date }, toDate: { gte: date } },
    select: { studentId: true, reason: true },
  });
  return new Map(rows.map((r) => [r.studentId, r.reason]));
}
