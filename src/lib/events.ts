import type { Db } from "./prisma.js";

/**
 * Domain events go through a transactional outbox: `publish` writes the event in the SAME
 * transaction as the change, so an event exists if and only if the change committed. The worker
 * (src/worker.ts) drains the outbox and runs the handlers with retries. Nothing is lost if Redis
 * or the worker is down at commit time.
 */
export type DomainEvents = {
  "attendance.submitted": { schoolId: string; sectionId: string; date: string; counts: Record<string, number> };
  "student.absent": { schoolId: string; studentId: string; sectionId: string; date: string };
  "exam.published": { schoolId: string; examId: string };
  "assignment.created": { schoolId: string; assignmentId: string };
  "submission.graded": { schoolId: string; submissionId: string };
  /** A student handed in (or updated) homework: their teacher hears about it. */
  "submission.received": { schoolId: string; submissionId: string };
  /** The teacher sent graded work back for changes: the student hears about it. */
  "submission.returned": { schoolId: string; submissionId: string };
  "absence.requested": { schoolId: string; requestId: string };
  "absence.decided": { schoolId: string; requestId: string };
  "invoice.issued": { schoolId: string; invoiceId: string };
  "payment.received": { schoolId: string; paymentId: string };
  /** A fee reminder: balance and day are captured when sent, so the message states what was owed then. */
  "invoice.reminder": { schoolId: string; invoiceId: string; balance: number; day: string };
  /** A message in a family conversation: the other side hears about it. */
  "message.sent": { schoolId: string; messageId: string };
};

export type EventType = keyof DomainEvents;

export async function publish<K extends EventType>(db: Db, type: K, payload: DomainEvents[K]): Promise<void> {
  await db.outboxEvent.create({ data: { type, payload } });
}

/** One insert for many events of a type, for bulk actions that would outlast a transaction one row at a time. */
export async function publishMany<K extends EventType>(db: Db, type: K, payloads: DomainEvents[K][]): Promise<void> {
  if (payloads.length) await db.outboxEvent.createMany({ data: payloads.map((payload) => ({ type, payload })) });
}
