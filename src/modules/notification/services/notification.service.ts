import { AppError } from "../../../utils/AppError.js";
import { prisma, type Db } from "../../../lib/prisma.js";
import { sendMail } from "../../../lib/mailer.js";
import { pageArgs, pageMeta, type Pagination } from "../../../utils/pagination.js";
import type { DomainEvents } from "../../../lib/events.js";
import { formatNpr } from "../../finance/services/ledger.js";
import { fillTemplate } from "../../../config/templates.config.js";
import { wordingFor } from "../../template/services/template.service.js";

// ─── Creation (called by outbox handlers inside their transaction) ────────────

/**
 * Notify every guardian of an absent student, honouring their preferences. Idempotent: the
 * dedupe key makes re-running (outbox retry, repeated corrections) a no-op.
 * Returns ids of notifications that still need their email sent.
 */
export async function notifyGuardiansOfAbsence(db: Db, e: DomainEvents["student.absent"]): Promise<string[]> {
  const student = await db.student.findFirst({
    where: { id: e.studentId, schoolId: e.schoolId },
    select: {
      firstName: true,
      lastName: true,
      school: { select: { name: true } },
      guardians: {
        select: {
          relationship: true,
          guardian: { select: { id: true, userId: true, email: true, notifyEmail: true, notifyInApp: true, firstName: true, lastName: true } },
        },
      },
    },
  });
  if (!student) return [];

  const section = await db.section.findFirst({ where: { id: e.sectionId, schoolId: e.schoolId }, select: { name: true, grade: { select: { name: true } } } });
  const wording = await wordingFor(db, e.schoolId, "absence");
  const name = `${student.firstName} ${student.lastName}`;
  const title = `${name} was marked absent`;
  const values = { school: student.school.name, student_name: name, class: section ? `${section.grade.name} – ${section.name}` : "", date: e.date };

  const rows = student.guardians.flatMap(({ guardian: g }) => {
    const body = fillTemplate(wording.body, { ...values, guardian_name: `${g.firstName} ${g.lastName}` });
    const inApp = g.notifyInApp && g.userId ? g.userId : null;
    const email = g.notifyEmail && g.email ? g.email : null;
    if (!inApp && !email) return [];
    return [
      {
        schoolId: e.schoolId,
        userId: inApp,
        type: "student.absent",
        title,
        body,
        data: { studentId: e.studentId, sectionId: e.sectionId, date: e.date },
        dedupeKey: `student.absent:${e.studentId}:${e.date}:${g.id}`,
        emailTo: email,
        emailStatus: email ? ("PENDING" as const) : null,
      },
    ];
  });
  if (!rows.length) return [];

  await db.notification.createMany({ data: rows, skipDuplicates: true });
  const pending = await db.notification.findMany({
    where: { dedupeKey: { in: rows.map((r) => r.dedupeKey) }, emailStatus: "PENDING" },
    select: { id: true },
  });
  return pending.map((n) => n.id);
}

/**
 * Results published: tell each student (in-app) and each of their guardians (by preference) once
 * per exam. Same idempotency as absences: the dedupe key makes retries a no-op.
 */
export async function notifyResultsPublished(db: Db, e: DomainEvents["exam.published"]): Promise<string[]> {
  const exam = await db.exam.findFirst({ where: { id: e.examId, schoolId: e.schoolId }, select: { name: true, school: { select: { name: true } } } });
  if (!exam) return [];
  const students = await db.student.findMany({
    where: { schoolId: e.schoolId, examMarks: { some: { examSubject: { examId: e.examId } } } },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      userId: true,
      guardians: { select: { guardian: { select: { id: true, userId: true, email: true, notifyEmail: true, notifyInApp: true, firstName: true, lastName: true } } } },
    },
  });
  const wording = await wordingFor(db, e.schoolId, "results");

  const rows = students.flatMap((st) => {
    const name = `${st.firstName} ${st.lastName}`;
    const title = `${exam.name} results are out`;
    const body = `${exam.school.name} has published ${exam.name} results for ${name}. Sign in to see the report card.`;
    const data = { studentId: st.id, examId: e.examId };
    const base = { schoolId: e.schoolId, type: "exam.published", title, body, data };
    // The student's own note keeps the built-in wording; the school's template speaks to families.
    const own = st.userId ? [{ ...base, userId: st.userId, dedupeKey: `exam.published:${e.examId}:${st.id}:self`, emailTo: null, emailStatus: null }] : [];
    const family = st.guardians.flatMap(({ guardian: g }) => {
      const inApp = g.notifyInApp && g.userId ? g.userId : null;
      const email = g.notifyEmail && g.email ? g.email : null;
      if (!inApp && !email) return [];
      const values = { school: exam.school.name, student_name: name, exam: exam.name, guardian_name: `${g.firstName} ${g.lastName}` };
      return [{
        ...base,
        title: fillTemplate(wording.subject ?? title, values),
        body: fillTemplate(wording.body, values),
        userId: inApp,
        dedupeKey: `exam.published:${e.examId}:${st.id}:${g.id}`,
        emailTo: email,
        emailStatus: email ? ("PENDING" as const) : null,
      }];
    });
    return [...own, ...family];
  });
  if (!rows.length) return [];

  await db.notification.createMany({ data: rows, skipDuplicates: true });
  const pending = await db.notification.findMany({
    where: { dedupeKey: { in: rows.map((r) => r.dedupeKey) }, emailStatus: "PENDING" },
    select: { id: true },
  });
  return pending.map((n) => n.id);
}

/** New homework: in-app note to each active student of the section who has an account. */
export async function notifyAssignmentCreated(db: Db, e: DomainEvents["assignment.created"]): Promise<string[]> {
  const a = await db.assignment.findFirst({
    where: { id: e.assignmentId, schoolId: e.schoolId },
    select: { title: true, dueAt: true, classSubject: { select: { sectionId: true, subject: { select: { name: true } } } } },
  });
  if (!a) return [];
  const students = await db.student.findMany({
    where: { schoolId: e.schoolId, userId: { not: null }, enrollments: { some: { sectionId: a.classSubject.sectionId, status: "ACTIVE" } } },
    select: { id: true, userId: true },
  });
  const due = a.dueAt.toISOString().slice(0, 10);
  await db.notification.createMany({
    data: students.map((st) => ({
      schoolId: e.schoolId,
      userId: st.userId,
      type: "assignment.created",
      title: `New homework: ${a.classSubject.subject.name}`,
      body: `${a.title}, due ${due}.`,
      data: { studentId: st.id, assignmentId: e.assignmentId },
      dedupeKey: `assignment.created:${e.assignmentId}:${st.id}`,
    })),
    skipDuplicates: true,
  });
  return []; // in-app only: homework would flood inboxes by email
}

/** Graded (or regraded) homework: in-app note to the student. */
export async function notifySubmissionGraded(db: Db, e: DomainEvents["submission.graded"]): Promise<string[]> {
  const s = await db.assignmentSubmission.findFirst({
    where: { id: e.submissionId, schoolId: e.schoolId },
    select: { gradedAt: true, points: true, studentId: true, student: { select: { userId: true } }, assignment: { select: { id: true, title: true, maxPoints: true } } },
  });
  if (!s?.student.userId || !s.gradedAt) return [];
  const score = s.points !== null && s.assignment.maxPoints !== null ? ` ${s.points}/${s.assignment.maxPoints}.` : "";
  await db.notification.createMany({
    data: [{
      schoolId: e.schoolId,
      userId: s.student.userId,
      type: "submission.graded",
      title: `Homework graded: ${s.assignment.title}`,
      body: `Your teacher has graded your work.${score}`,
      data: { studentId: s.studentId, assignmentId: s.assignment.id },
      dedupeKey: `submission.graded:${e.submissionId}:${s.gradedAt.getTime()}`, // each regrade notifies once
    }],
    skipDuplicates: true,
  });
  return [];
}

/** A hand-in: in-app note to the subject's teacher (one per hand-in, so an edited one notifies again). */
export async function notifySubmissionReceived(db: Db, e: DomainEvents["submission.received"]): Promise<string[]> {
  const s = await db.assignmentSubmission.findFirst({
    where: { id: e.submissionId, schoolId: e.schoolId },
    select: {
      submittedAt: true,
      student: { select: { firstName: true, lastName: true } },
      assignment: { select: { id: true, title: true, dueAt: true, classSubject: { select: { teacher: { select: { userId: true, isActive: true } } } } } },
    },
  });
  const teacher = s?.assignment.classSubject.teacher;
  if (!s || !teacher?.isActive) return [];
  const late = s.submittedAt > s.assignment.dueAt ? " (late)" : "";
  await db.notification.createMany({
    data: [{
      schoolId: e.schoolId,
      userId: teacher.userId,
      type: "submission.received",
      title: `Handed in: ${s.assignment.title}`,
      body: `${s.student.firstName} ${s.student.lastName} handed in their work${late}.`,
      data: { assignmentId: s.assignment.id },
      dedupeKey: `submission.received:${e.submissionId}:${s.submittedAt.getTime()}`,
    }],
    skipDuplicates: true,
  });
  return []; // in-app only
}

/** Work sent back for changes: in-app note to the student, with the teacher's comment. */
export async function notifySubmissionReturned(db: Db, e: DomainEvents["submission.returned"]): Promise<string[]> {
  const s = await db.assignmentSubmission.findFirst({
    where: { id: e.submissionId, schoolId: e.schoolId },
    select: { updatedAt: true, feedback: true, studentId: true, student: { select: { userId: true } }, assignment: { select: { id: true, title: true } } },
  });
  if (!s?.student.userId) return [];
  await db.notification.createMany({
    data: [{
      schoolId: e.schoolId,
      userId: s.student.userId,
      type: "submission.returned",
      title: `Returned for changes: ${s.assignment.title}`,
      body: s.feedback ? `Your teacher says: ${s.feedback}` : "Your teacher has asked you to change your work and hand it in again.",
      data: { studentId: s.studentId, assignmentId: s.assignment.id },
      dedupeKey: `submission.returned:${e.submissionId}:${s.updatedAt.getTime()}`,
    }],
    skipDuplicates: true,
  });
  return [];
}

/** Guardians of an invoice's student, by their preferences (in-app and/or email). */
async function notifyFamilyAboutInvoice(
  db: Db,
  schoolId: string,
  invoiceId: string,
  type: string,
  message: (ctx: { student: string; school: string; number: string; title: string; dueDate: Date; guardianName: string }) => { title: string; body: string; key: string }
): Promise<string[]> {
  const inv = await db.invoice.findFirst({
    where: { id: invoiceId, schoolId },
    select: {
      number: true,
      title: true,
      dueDate: true,
      school: { select: { name: true } },
      student: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          guardians: { select: { guardian: { select: { id: true, userId: true, email: true, notifyEmail: true, notifyInApp: true, firstName: true, lastName: true } } } },
        },
      },
    },
  });
  if (!inv) return [];
  const rows = inv.student.guardians.flatMap(({ guardian: g }) => {
    const inApp = g.notifyInApp && g.userId ? g.userId : null;
    const email = g.notifyEmail && g.email ? g.email : null;
    if (!inApp && !email) return [];
    const m = message({ student: `${inv.student.firstName} ${inv.student.lastName}`, school: inv.school.name, number: inv.number, title: inv.title, dueDate: inv.dueDate, guardianName: `${g.firstName} ${g.lastName}` });
    return [{
      schoolId,
      userId: inApp,
      type,
      title: m.title,
      body: m.body,
      data: { studentId: inv.student.id, invoiceId },
      dedupeKey: `${m.key}:${g.id}`,
      emailTo: email,
      emailStatus: email ? ("PENDING" as const) : null,
    }];
  });
  if (!rows.length) return [];
  await db.notification.createMany({ data: rows, skipDuplicates: true });
  const pending = await db.notification.findMany({ where: { dedupeKey: { in: rows.map((r) => r.dedupeKey) }, emailStatus: "PENDING" }, select: { id: true } });
  return pending.map((n) => n.id);
}

export async function notifyInvoiceIssued(db: Db, e: DomainEvents["invoice.issued"]): Promise<string[]> {
  const total = (await db.invoiceItem.aggregate({ where: { invoiceId: e.invoiceId }, _sum: { amount: true } }))._sum.amount ?? 0;
  return notifyFamilyAboutInvoice(db, e.schoolId, e.invoiceId, "invoice.issued", (c) => ({
    title: `New invoice: ${c.title}`,
    body: `${c.school} has issued invoice ${c.number} (${c.title}) for ${c.student}: ${formatNpr(total)}, due ${c.dueDate.toISOString().slice(0, 10)}.`,
    key: `invoice.issued:${e.invoiceId}`,
  }));
}

export async function notifyPaymentReceived(db: Db, e: DomainEvents["payment.received"]): Promise<string[]> {
  const p = await db.payment.findFirst({ where: { id: e.paymentId, schoolId: e.schoolId }, select: { amount: true, receiptNumber: true, invoiceId: true } });
  if (!p) return [];
  return notifyFamilyAboutInvoice(db, e.schoolId, p.invoiceId, "payment.received", (c) => ({
    title: `Payment received: ${formatNpr(p.amount)}`,
    body: `${c.school} received ${formatNpr(p.amount)} for ${c.student} against invoice ${c.number}. Receipt ${p.receiptNumber}.`,
    key: `payment.received:${e.paymentId}`,
  }));
}

export async function notifyInvoiceReminder(db: Db, e: DomainEvents["invoice.reminder"]): Promise<string[]> {
  const wording = await wordingFor(db, e.schoolId, "fee");
  return notifyFamilyAboutInvoice(db, e.schoolId, e.invoiceId, "invoice.reminder", (c) => ({
    title: `Fee reminder: ${c.title}`,
    body: fillTemplate(wording.body, {
      school: c.school,
      student_name: c.student,
      guardian_name: c.guardianName,
      amount: formatNpr(e.balance),
      invoice: c.number,
      invoice_title: c.title,
      due_date: c.dueDate.toISOString().slice(0, 10),
    }),
    // One reminder per invoice per day, however many times staff press send.
    key: `invoice.reminder:${e.invoiceId}:${e.day}`,
  }));
}

/**
 * A new message in a family conversation. From the family: the staff already in the conversation
 * (else the class teacher), in-app. From the school: the guardian, by their preferences.
 */
export async function notifyMessage(db: Db, e: DomainEvents["message.sent"]): Promise<string[]> {
  const m = await db.message.findFirst({
    where: { id: e.messageId, schoolId: e.schoolId },
    select: {
      body: true,
      senderId: true,
      school: { select: { name: true } },
      thread: {
        select: {
          id: true,
          studentId: true,
          student: {
            select: {
              firstName: true,
              lastName: true,
              enrollments: { where: { status: "ACTIVE", academicYear: { isCurrent: true } }, take: 1, select: { section: { select: { classTeacher: { select: { userId: true, isActive: true } } } } } },
            },
          },
          guardian: { select: { id: true, userId: true, email: true, notifyEmail: true, notifyInApp: true, firstName: true, lastName: true } },
          messages: { select: { senderId: true }, distinct: ["senderId"] },
        },
      },
    },
  });
  if (!m) return [];
  const { thread: t } = m;
  const g = t.guardian;
  const student = `${t.student.firstName} ${t.student.lastName}`;
  const excerpt = m.body.length > 280 ? `${m.body.slice(0, 279)}…` : m.body;
  const data = { threadId: t.id, studentId: t.studentId };

  if (g.userId === m.senderId) {
    const staff = new Set(t.messages.map((x) => x.senderId).filter((id) => id !== m.senderId));
    const classTeacher = t.student.enrollments[0]?.section.classTeacher;
    if (!staff.size && classTeacher?.isActive) staff.add(classTeacher.userId);
    await db.notification.createMany({
      data: [...staff].map((userId) => ({
        schoolId: e.schoolId,
        userId,
        type: "message.sent",
        title: `Message from ${g.firstName} ${g.lastName}`,
        body: `About ${student}: ${excerpt}`,
        data,
        dedupeKey: `message.sent:${e.messageId}:${userId}`,
      })),
      skipDuplicates: true,
    });
    return []; // staff hear in-app
  }

  const inApp = g.notifyInApp && g.userId ? g.userId : null;
  const email = g.notifyEmail && g.email ? g.email : null;
  if (!inApp && !email) return [];
  const dedupeKey = `message.sent:${e.messageId}:${g.id}`;
  await db.notification.createMany({
    data: [{
      schoolId: e.schoolId,
      userId: inApp,
      type: "message.sent",
      title: `Message from ${m.school.name}`,
      body: `About ${student}: ${excerpt}\n\nReply in itscool.`,
      data,
      dedupeKey,
      emailTo: email,
      emailStatus: email ? ("PENDING" as const) : null,
    }],
    skipDuplicates: true,
  });
  return (await db.notification.findMany({ where: { dedupeKey, emailStatus: "PENDING" }, select: { id: true } })).map((n) => n.id);
}

// ─── Email delivery (BullMQ job) ─────────────────────────────────────────────

/** Send one notification's email. Throws on failure so the queue retries with backoff. */
export async function deliverEmail(notificationId: string): Promise<void> {
  const n = await prisma.notification.findUnique({ where: { id: notificationId } });
  if (!n || n.emailStatus !== "PENDING" || !n.emailTo) return; // already sent, failed for good, or no email
  await sendMail(n.emailTo, n.title, n.body);
  await prisma.notification.update({ where: { id: n.id }, data: { emailStatus: "SENT", emailSentAt: new Date(), emailError: null } });
}

export async function markEmailFailed(notificationId: string, error: string): Promise<void> {
  await prisma.notification.updateMany({
    where: { id: notificationId, emailStatus: "PENDING" },
    data: { emailStatus: "FAILED", emailError: error.slice(0, 500) },
  });
}

// ─── Inbox (API) ─────────────────────────────────────────────────────────────

export async function listMine(schoolId: string, userId: string, q: Pagination & { unread?: boolean }) {
  const where = { schoolId, userId, ...(q.unread && { readAt: null }) };
  const [items, total, unread] = await Promise.all([
    prisma.notification.findMany({
      where,
      select: { id: true, type: true, title: true, body: true, data: true, readAt: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      ...pageArgs(q),
    }),
    prisma.notification.count({ where }),
    prisma.notification.count({ where: { schoolId, userId, readAt: null } }),
  ]);
  return { items, meta: { ...pageMeta(total, q), unread } };
}

export async function markRead(schoolId: string, userId: string, id: string): Promise<void> {
  const { count } = await prisma.notification.updateMany({
    where: { id, schoolId, userId },
    data: { readAt: new Date() },
  });
  if (count === 0) throw new AppError("NOT_FOUND", "Notification not found.", 404);
}

export async function markAllRead(schoolId: string, userId: string): Promise<number> {
  const { count } = await prisma.notification.updateMany({ where: { schoolId, userId, readAt: null }, data: { readAt: new Date() } });
  return count;
}

// ─── Guardian self-service preferences ───────────────────────────────────────

export async function getMyPreferences(schoolId: string, userId: string) {
  const g = await prisma.guardian.findFirst({ where: { schoolId, userId }, select: { notifyEmail: true, notifyInApp: true, email: true } });
  if (!g) throw new AppError("NOT_FOUND", "You are not a guardian in this school.", 404);
  return g;
}

export async function updateMyPreferences(schoolId: string, userId: string, data: { notifyEmail?: boolean; notifyInApp?: boolean }) {
  await getMyPreferences(schoolId, userId);
  await prisma.guardian.updateMany({ where: { schoolId, userId }, data });
  return getMyPreferences(schoolId, userId);
}

const fmtDay = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const span = (from: Date, to: Date) => (from.getTime() === to.getTime() ? fmtDay(from) : `${fmtDay(from)} – ${fmtDay(to)}`);

/** A family asked for an absence: in-app note to the class teacher of the child's current class. */
export async function notifyAbsenceRequested(db: Db, e: DomainEvents["absence.requested"]): Promise<string[]> {
  const r = await db.absenceRequest.findFirst({
    where: { id: e.requestId, schoolId: e.schoolId },
    select: {
      fromDate: true,
      toDate: true,
      reason: true,
      student: {
        select: {
          firstName: true,
          lastName: true,
          enrollments: { where: { status: "ACTIVE", academicYear: { isCurrent: true } }, take: 1, select: { section: { select: { classTeacher: { select: { userId: true, isActive: true } } } } } },
        },
      },
    },
  });
  const teacher = r?.student.enrollments[0]?.section.classTeacher;
  if (!r || !teacher?.isActive) return [];
  await db.notification.createMany({
    data: [{
      schoolId: e.schoolId,
      userId: teacher.userId,
      type: "absence.requested",
      title: `Absence request: ${r.student.firstName} ${r.student.lastName}`,
      body: `${span(r.fromDate, r.toDate)}. ${r.reason}`,
      data: { requestId: e.requestId },
      dedupeKey: `absence.requested:${e.requestId}`,
    }],
    skipDuplicates: true,
  });
  return [];
}

/** The school answered: in-app note to the guardian who asked. */
export async function notifyAbsenceDecided(db: Db, e: DomainEvents["absence.decided"]): Promise<string[]> {
  const r = await db.absenceRequest.findFirst({
    where: { id: e.requestId, schoolId: e.schoolId },
    select: { status: true, fromDate: true, toDate: true, decisionNote: true, student: { select: { firstName: true } }, guardian: { select: { userId: true } } },
  });
  if (!r?.guardian.userId || r.status === "PENDING") return [];
  const ok = r.status === "APPROVED";
  await db.notification.createMany({
    data: [{
      schoolId: e.schoolId,
      userId: r.guardian.userId,
      type: "absence.decided",
      title: `${r.student.firstName}'s absence ${ok ? "approved" : "not approved"}`,
      body: `${span(r.fromDate, r.toDate)}.${r.decisionNote ? ` ${r.decisionNote}` : ""}`,
      data: { requestId: e.requestId },
      dedupeKey: `absence.decided:${e.requestId}`,
    }],
    skipDuplicates: true,
  });
  return [];
}
