/**
 * Homework. Teachers set and grade assignments for the class subjects they teach (admins holding
 * assignment.manage: any). Students submit their own work; submissions after the due date are
 * accepted but flagged late, and lock once graded. Families see it all through the portal.
 */
import { AppError } from "../../../utils/AppError.js";
import { prisma } from "../../../lib/prisma.js";
import { publish } from "../../../lib/events.js";
import { hasPermission } from "../../../middleware/auth/authorize.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import { assertCanViewStudent } from "../../student/services/student.service.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { liveDocuments } from "../../document/documentSelect.js";
import type { CreateAssignmentInput, GradeInput, ListAssignmentsQuery, SubmitInput, UpdateAssignmentInput } from "../validators/assignment.validator.js";

// shortcut: repository layer folded in; these queries are assignment-specific and used only here.

const classSubjectSelect = {
  id: true,
  subject: { select: { id: true, name: true } },
  section: { select: { id: true, name: true, grade: { select: { id: true, name: true } } } },
  teacher: { select: { id: true, user: { select: { id: true, email: true } } } },
} satisfies Prisma.ClassSubjectSelect;

const assignmentInclude = {
  classSubject: { select: classSubjectSelect },
  documents: liveDocuments,
  _count: { select: { submissions: true } },
} satisfies Prisma.AssignmentInclude;

const isLate = (submittedAt: Date, dueAt: Date) => submittedAt.getTime() > dueAt.getTime();

/** Admins (assignment.manage) any class subject; teachers only the ones assigned to them. */
export async function assertCanManage(schoolId: string, userId: string, classSubjectId: string) {
  const cs = await prisma.classSubject.findFirst({
    where: { id: classSubjectId, schoolId },
    select: { id: true, sectionId: true, teacher: { select: { userId: true, isActive: true } } },
  });
  if (!cs) throw new AppError("NOT_FOUND", "Class subject not found.", 404);
  const teaches = cs.teacher?.userId === userId && cs.teacher.isActive;
  if (!teaches && !(await hasPermission(schoolId, userId, "assignment.manage"))) {
    throw new AppError("FORBIDDEN", "You can only manage homework for subjects you teach.", 403);
  }
  return cs;
}

async function getRow(schoolId: string, id: string) {
  const a = await prisma.assignment.findFirst({ where: { id, schoolId } });
  if (!a) throw new AppError("NOT_FOUND", "Assignment not found.", 404);
  return a;
}

// ─── Teacher / admin ─────────────────────────────────────────────────────────

/** Create homework for one class subject, or the same homework for several sections at once (all or none). */
export async function createAssignment(schoolId: string, userId: string, data: CreateAssignmentInput) {
  const { alsoClassSubjectIds, ...fields } = data;
  const targets = [...new Set([data.classSubjectId, ...(alsoClassSubjectIds ?? [])])];
  for (const csId of targets) await assertCanManage(schoolId, userId, csId);
  const created = await prisma.$transaction(async (tx) => {
    const out = [];
    for (const classSubjectId of targets) {
      const a = await tx.assignment.create({
        data: { schoolId, classSubjectId, title: fields.title, instructions: fields.instructions, dueAt: fields.dueAt, maxPoints: fields.maxPoints ?? null },
        include: assignmentInclude,
      });
      await publish(tx, "assignment.created", { schoolId, assignmentId: a.id });
      await recordAudit({ schoolId, action: "assignment.create", entityType: "Assignment", entityId: a.id, newValues: { ...fields, classSubjectId } }, tx);
      out.push(a);
    }
    return out;
  });
  return { ...created[0]!, sectionsAssigned: created.length };
}

export async function listAssignments(schoolId: string, userId: string, q: ListAssignmentsQuery) {
  const manage = await hasPermission(schoolId, userId, "assignment.manage");
  const now = new Date();
  const rows = await prisma.assignment.findMany({
    where: {
      schoolId,
      ...(q.classSubjectId && { classSubjectId: q.classSubjectId }),
      ...(q.when === "upcoming" && { dueAt: { gte: now } }),
      ...(q.when === "past" && { dueAt: { lt: now } }),
      classSubject: {
        ...(q.sectionId && { sectionId: q.sectionId }),
        ...(!manage && { teacher: { userId } }), // teachers: only their own classes
      },
    },
    include: assignmentInclude,
    orderBy: { dueAt: q.when === "upcoming" ? "asc" : "desc" },
    take: 200,
  });
  // What the teacher still has to mark: handed in, not graded yet.
  const ungraded = await prisma.assignmentSubmission.groupBy({
    by: ["assignmentId"],
    where: { schoolId, assignmentId: { in: rows.map((r) => r.id) }, gradedAt: null },
    _count: { _all: true },
  });
  const toGrade = new Map(ungraded.map((g) => [g.assignmentId, g._count._all]));
  return rows.map((r) => ({ ...r, toGrade: toGrade.get(r.id) ?? 0 }));
}

export async function getAssignment(schoolId: string, userId: string, id: string) {
  const a = await getRow(schoolId, id);
  await assertCanManage(schoolId, userId, a.classSubjectId);
  return prisma.assignment.findFirstOrThrow({ where: { id, schoolId }, include: assignmentInclude });
}

export async function updateAssignment(schoolId: string, userId: string, id: string, data: UpdateAssignmentInput) {
  const before = await getRow(schoolId, id);
  await assertCanManage(schoolId, userId, before.classSubjectId);
  if (data.maxPoints !== undefined) {
    const over = await prisma.assignmentSubmission.count({
      where: { assignmentId: id, points: data.maxPoints === null ? { not: null } : { gt: data.maxPoints } },
    });
    if (over) throw new AppError("CONFLICT", `${over} graded submission(s) have points above that; regrade them first.`, 409);
  }
  return prisma.$transaction(async (tx) => {
    const a = await tx.assignment.update({ where: { id, schoolId }, data, include: assignmentInclude });
    await recordAudit(
      { schoolId, action: "assignment.update", entityType: "Assignment", entityId: id, oldValues: { title: before.title, dueAt: before.dueAt, maxPoints: before.maxPoints }, newValues: data },
      tx
    );
    return a;
  });
}

export async function deleteAssignment(schoolId: string, userId: string, id: string) {
  const a = await getRow(schoolId, id);
  await assertCanManage(schoolId, userId, a.classSubjectId);
  // Students' work is never thrown away with the assignment.
  const work = await prisma.assignmentSubmission.count({ where: { assignmentId: id } });
  if (work) throw new AppError("CONFLICT", `${work} student(s) already handed this in, so it can't be deleted.`, 409);
  await prisma.$transaction(async (tx) => {
    // Attachments hold a NoAction FK even once soft-deleted: retire live ones, then let go of all of them.
    await tx.document.updateMany({ where: { assignmentId: id, deletedAt: null }, data: { deletedAt: new Date() } });
    await tx.document.updateMany({ where: { assignmentId: id }, data: { assignmentId: null } });
    await tx.assignment.delete({ where: { id, schoolId } });
    await recordAudit({ schoolId, action: "assignment.delete", entityType: "Assignment", entityId: id, oldValues: { title: a.title } }, tx);
  });
}

/** Every active student of the section with their submission (or none yet). */
export async function listSubmissions(schoolId: string, userId: string, id: string) {
  const a = await getRow(schoolId, id);
  const cs = await assertCanManage(schoolId, userId, a.classSubjectId);
  const [enrolled, submissions] = await Promise.all([
    prisma.enrollment.findMany({
      where: { schoolId, sectionId: cs.sectionId, status: "ACTIVE" },
      select: { rollNumber: true, student: { select: { id: true, firstName: true, lastName: true } } },
    }),
    prisma.assignmentSubmission.findMany({
      where: { schoolId, assignmentId: id },
      include: { student: { select: { id: true, firstName: true, lastName: true } }, documents: liveDocuments },
    }),
  ]);
  const byStudent = new Map(submissions.map((s) => [s.studentId, s]));
  const pastDue = a.dueAt.getTime() < Date.now();
  const rows = enrolled.map((e) => ({ student: e.student, rollNumber: e.rollNumber, enrolled: true }));
  // Work from students who have since left the section is still shown.
  for (const s of submissions) if (!rows.some((r) => r.student.id === s.studentId)) rows.push({ student: s.student, rollNumber: null, enrolled: false });

  return rows
    .map((r) => {
      const s = byStudent.get(r.student.id);
      return {
        student: { id: r.student.id, name: `${r.student.firstName} ${r.student.lastName}` },
        rollNumber: r.rollNumber,
        enrolled: r.enrolled,
        missing: (!s && pastDue) || s?.kind === "MISSING",
        submission: s
          ? { body: s.body, link: s.link, kind: s.kind, submittedAt: s.submittedAt, late: s.kind === "ONLINE" && isLate(s.submittedAt, a.dueAt), points: s.points, feedback: s.feedback, gradedAt: s.gradedAt, documents: s.documents }
          : null,
      };
    })
    .sort((x, y) => (x.rollNumber ?? "~").localeCompare(y.rollNumber ?? "~", undefined, { numeric: true }) || x.student.name.localeCompare(y.student.name));
}

export async function gradeSubmission(schoolId: string, userId: string, id: string, studentId: string, data: GradeInput) {
  const a = await getRow(schoolId, id);
  await assertCanManage(schoolId, userId, a.classSubjectId);
  if (a.maxPoints === null && data.points !== null) throw new AppError("BAD_REQUEST", "This assignment has no points; give feedback only.", 400);
  if (a.maxPoints !== null && data.points !== null && data.points > a.maxPoints) throw new AppError("BAD_REQUEST", `Points cannot be more than ${a.maxPoints}.`, 400);
  if (data.points === null && !data.feedback) throw new AppError("BAD_REQUEST", "Give points or feedback.", 400);

  let before = await prisma.assignmentSubmission.findUnique({ where: { assignmentId_studentId: { assignmentId: id, studentId } } });
  if (before && before.schoolId !== schoolId) before = null;
  if (!before && !data.onPaper) throw new AppError("NOT_FOUND", "This student hasn't handed anything in yet.", 404);
  if (!before) {
    const inClass = await prisma.enrollment.findFirst({ where: { schoolId, studentId, status: "ACTIVE", section: { classSubjects: { some: { id: a.classSubjectId } } } }, select: { id: true } });
    if (!inClass) throw new AppError("NOT_FOUND", "That student isn't in this class.", 404);
  }

  return prisma.$transaction(async (tx) => {
    const grade = { points: data.points, feedback: data.feedback ?? null, gradedAt: new Date() };
    const s = before
      ? await tx.assignmentSubmission.update({ where: { id: before.id }, data: { ...grade, ...(data.onPaper && { kind: "PAPER" as const }) } })
      : await tx.assignmentSubmission.create({ data: { schoolId, assignmentId: id, studentId, body: "", submittedAt: new Date(), kind: "PAPER", ...grade } });
    await publish(tx, "submission.graded", { schoolId, submissionId: s.id });
    await recordAudit(
      {
        schoolId,
        action: before?.gradedAt ? "submission.regrade" : "submission.grade",
        entityType: "AssignmentSubmission",
        entityId: s.id,
        ...(before?.gradedAt && { oldValues: { points: before.points, feedback: before.feedback, kind: before.kind } }),
        newValues: { points: s.points, feedback: s.feedback },
      },
      tx
    );
    return s;
  });
}

/**
 * After the due date: everyone in the class who handed nothing in gets "Not handed in" and zero (if the
 * homework has points), so the grade book is complete. Returning one later lets that student hand in late.
 */
export async function markMissing(schoolId: string, userId: string, id: string) {
  const a = await getRow(schoolId, id);
  const cs = await assertCanManage(schoolId, userId, a.classSubjectId);
  if (a.dueAt.getTime() > Date.now()) throw new AppError("BAD_REQUEST", "It isn't due yet, so nobody is missing it.", 400);
  return prisma.$transaction(async (tx) => {
    const missing = await tx.enrollment.findMany({
      where: { schoolId, sectionId: cs.sectionId, status: "ACTIVE", student: { submissions: { none: { assignmentId: id } } } },
      select: { studentId: true },
    });
    const now = new Date();
    await tx.assignmentSubmission.createMany({
      data: missing.map((m) => ({ schoolId, assignmentId: id, studentId: m.studentId, body: "", submittedAt: now, kind: "MISSING" as const, points: a.maxPoints === null ? null : 0, feedback: "Not handed in", gradedAt: now })),
      skipDuplicates: true, // a last-second hand-in wins
    });
    await recordAudit({ schoolId, action: "submission.mark_missing", entityType: "Assignment", entityId: id, newValues: { students: missing.map((m) => m.studentId) } }, tx);
    return { marked: missing.length };
  });
}

/**
 * Send graded work back: the grade is cleared and the student can change and hand it in again.
 * The note (if any) becomes the feedback they see; the old grade stays in the audit log.
 */
export async function returnSubmission(schoolId: string, userId: string, id: string, studentId: string, note: string | null) {
  const a = await getRow(schoolId, id);
  await assertCanManage(schoolId, userId, a.classSubjectId);
  const before = await prisma.assignmentSubmission.findUnique({ where: { assignmentId_studentId: { assignmentId: id, studentId } } });
  if (!before || before.schoolId !== schoolId) throw new AppError("NOT_FOUND", "This student hasn't handed anything in yet.", 404);
  return prisma.$transaction(async (tx) => {
    const s = await tx.assignmentSubmission.update({ where: { id: before.id }, data: { points: null, gradedAt: null, feedback: note } });
    await publish(tx, "submission.returned", { schoolId, submissionId: s.id });
    await recordAudit(
      { schoolId, action: "submission.return", entityType: "AssignmentSubmission", entityId: s.id, oldValues: { points: before.points, feedback: before.feedback, gradedAt: before.gradedAt }, newValues: { feedback: note } },
      tx
    );
    return s;
  });
}

// ─── Students and families ───────────────────────────────────────────────────

/** The student's current-year homework with their own submission; visible to them and their guardians. */
export async function studentAssignments(schoolId: string, userId: string, studentId: string) {
  await assertCanViewStudent(schoolId, userId, studentId);
  const enrollment = await prisma.enrollment.findFirst({
    where: { schoolId, studentId, status: "ACTIVE", academicYear: { isCurrent: true } },
    select: { sectionId: true },
  });
  if (!enrollment) return [];
  const now = Date.now();
  const list = await prisma.assignment.findMany({
    where: { schoolId, classSubject: { sectionId: enrollment.sectionId } },
    select: {
      id: true,
      title: true,
      instructions: true,
      dueAt: true,
      maxPoints: true,
      createdAt: true,
      classSubject: { select: { subject: { select: { name: true } }, teacher: { select: { user: { select: { email: true } } } } } },
      documents: liveDocuments,
      submissions: { where: { studentId }, select: { body: true, link: true, kind: true, submittedAt: true, points: true, feedback: true, gradedAt: true, documents: liveDocuments } },
    },
    orderBy: { dueAt: "desc" },
    take: 200,
  });
  return list.map(({ submissions, ...a }) => {
    const s = submissions[0] ?? null;
    // Marked missing by the teacher: still MISSING to the student (with the zero and note), not "handed in".
    const status = s?.kind === "MISSING" ? "MISSING" : s?.gradedAt ? "GRADED" : s ? "SUBMITTED" : a.dueAt.getTime() < now ? "MISSING" : "TODO";
    return { ...a, status, submission: s && { ...s, late: s.kind === "ONLINE" && isLate(s.submittedAt, a.dueAt) } };
  });
}

/** Only the student themself hands in work, and only for their own section's homework. */
export async function submit(schoolId: string, userId: string, studentId: string, assignmentId: string, data: SubmitInput) {
  const student = await prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { userId: true } });
  if (!student) throw new AppError("NOT_FOUND", "Student not found", 404);
  if (student.userId !== userId) throw new AppError("FORBIDDEN", "Only the student can hand in their own work.", 403);

  const a = await prisma.assignment.findFirst({
    where: { id: assignmentId, schoolId, classSubject: { section: { academicYear: { isCurrent: true }, enrollments: { some: { studentId, status: "ACTIVE" } } } } },
    select: { id: true },
  });
  if (!a) throw new AppError("NOT_FOUND", "Assignment not found.", 404);

  const existing = await prisma.assignmentSubmission.findUnique({ where: { assignmentId_studentId: { assignmentId, studentId } }, select: { id: true, gradedAt: true, body: true, link: true } });
  if (existing?.gradedAt) throw new AppError("CONFLICT", "This work has been graded, so it can't be changed.", 409);
  // Saving the same work again changes nothing, so an on-time hand-in can't turn late by accident.
  if (existing && existing.body === data.body && existing.link === (data.link ?? null)) {
    return (await studentAssignments(schoolId, userId, studentId)).find((x) => x.id === assignmentId)!;
  }

  const fields = { body: data.body, link: data.link ?? null, submittedAt: new Date(), kind: "ONLINE" as const };
  await prisma.$transaction(async (tx) => {
    let submissionId: string;
    if (existing) {
      // Guarded write: a grade landing after the check above must still win.
      const { count } = await tx.assignmentSubmission.updateMany({ where: { assignmentId, studentId, gradedAt: null }, data: fields });
      if (!count) throw new AppError("CONFLICT", "This work has been graded, so it can't be changed.", 409);
      submissionId = existing.id;
    } else {
      submissionId = (await tx.assignmentSubmission.create({ data: { schoolId, assignmentId, studentId, ...fields } })).id; // concurrent first hand-in: P2002 → 409
    }
    await publish(tx, "submission.received", { schoolId, submissionId });
  });
  return (await studentAssignments(schoolId, userId, studentId)).find((x) => x.id === assignmentId)!; // same filter as above
}
