import { prisma, type Db } from "../lib/prisma.js";
import { enqueueEmail } from "../lib/queue.js";
import { logger } from "../config/logger/logger.js";
import type { DomainEvents, EventType } from "../lib/events.js";
import {
  notifyAssignmentCreated,
  notifyGuardiansOfAbsence,
  notifyInvoiceIssued,
  notifyInvoiceReminder,
  notifyMessage,
  notifyPaymentReceived,
  notifyResultsPublished,
  notifySubmissionGraded,
  notifySubmissionReceived,
  notifySubmissionReturned,
  notifyAbsenceRequested,
  notifyAbsenceDecided,
} from "../modules/notification/services/notification.service.js";

const MAX_ATTEMPTS = 8;

/** Handlers run inside the event's transaction; they return notification ids that need an email. */
const handlers: { [K in EventType]: (db: Db, payload: DomainEvents[K]) => Promise<string[]> } = {
  "student.absent": notifyGuardiansOfAbsence,
  "exam.published": notifyResultsPublished,
  "assignment.created": notifyAssignmentCreated,
  "submission.graded": notifySubmissionGraded,
  "submission.received": notifySubmissionReceived,
  "submission.returned": notifySubmissionReturned,
  "absence.requested": notifyAbsenceRequested,
  "absence.decided": notifyAbsenceDecided,
  "invoice.issued": notifyInvoiceIssued,
  "payment.received": notifyPaymentReceived,
  "invoice.reminder": notifyInvoiceReminder,
  "message.sent": notifyMessage,
  "attendance.submitted": async (_db, e) => {
    logger.info({ event: "attendance.submitted", ...e }, "attendance submitted");
    return [];
  },
};

type Row = { id: string; type: string; payload: unknown; attempts: number };

/**
 * Process due outbox events one at a time, each in its own transaction with the row locked
 * (FOR UPDATE SKIP LOCKED), so several workers can drain concurrently without double handling.
 * Returns how many events were handled.
 */
export async function drainOutbox(max = 100): Promise<number> {
  let handled = 0;
  for (; handled < max; handled++) {
    let current: Row | undefined;
    try {
      const emails = await prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Row[]>`
          SELECT id, type, payload, attempts FROM "OutboxEvent"
          WHERE "processedAt" IS NULL AND "availableAt" <= now()
          ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED`;
        current = rows[0];
        if (!current) return null;
        const handler = handlers[current.type as EventType] as ((db: Db, p: unknown) => Promise<string[]>) | undefined;
        if (!handler) throw new Error(`No handler for event type ${current.type}`);
        const ids = await handler(tx, current.payload);
        await tx.outboxEvent.update({ where: { id: current.id }, data: { processedAt: new Date(), attempts: { increment: 1 } } });
        return ids;
      });
      if (emails === null) break;
      // After commit. If Redis is unavailable the sweeper re-enqueues PENDING emails later.
      await Promise.all(emails.map((id) => enqueueEmail(id))).catch((err: unknown) =>
        logger.warn({ err }, "could not enqueue emails; the sweeper will retry")
      );
    } catch (err) {
      if (!current) throw err; // couldn't even read the outbox: let the caller back off
      const attempts = current.attempts + 1;
      const giveUp = attempts >= MAX_ATTEMPTS;
      logger.error({ err, eventId: current.id, type: current.type, attempts }, giveUp ? "outbox event abandoned" : "outbox event failed");
      await prisma.outboxEvent.update({
        where: { id: current.id },
        data: {
          attempts,
          lastError: String(err instanceof Error ? err.message : err).slice(0, 1000),
          // exponential backoff: 2s, 4s, 8s ... capped at ~4 min
          availableAt: new Date(Date.now() + Math.min(2 ** attempts, 256) * 1000),
          ...(giveUp && { processedAt: new Date() }),
        },
      });
    }
  }
  return handled;
}

/** Re-enqueue emails that were created but never made it onto the queue (e.g. Redis was down). */
export async function requeueStuckEmails(olderThanMs = 120_000): Promise<number> {
  const stuck = await prisma.notification.findMany({
    where: { emailStatus: "PENDING", createdAt: { lt: new Date(Date.now() - olderThanMs) } },
    select: { id: true },
    take: 500,
  });
  await Promise.all(stuck.map((n) => enqueueEmail(n.id)));
  return stuck.length;
}
