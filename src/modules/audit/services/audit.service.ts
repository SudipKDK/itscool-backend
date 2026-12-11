import { prisma, type Db } from "../../../lib/prisma.js";
import { getRequestContext } from "../../../lib/requestContext.js";
import { pageArgs, pageMeta, type Paginated } from "../../../utils/pagination.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { ListAuditLogsQuery } from "../validators/audit.validator.js";

type AuditEntry = {
  schoolId: string | null;
  action: string; // "<entity>.<verb>", e.g. "student.update"
  entityType: string;
  entityId: string;
  oldValues?: unknown;
  newValues?: unknown;
};

const toJson = (v: unknown) =>
  v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue);

/**
 * Record an audit entry. Pass the transaction client so the entry commits (or rolls back)
 * together with the change it describes. Actor, IP and user agent come from the request context.
 */
export async function recordAudit(entry: AuditEntry, db: Db = prisma): Promise<void> {
  await db.auditLog.create({ data: toRow(entry) });
}

/** One row per entity in a single insert, for bulk actions, so each entity's history shows them. */
export async function recordAudits(entries: AuditEntry[], db: Db = prisma): Promise<void> {
  if (entries.length) await db.auditLog.createMany({ data: entries.map(toRow) });
}

function toRow(entry: AuditEntry) {
  const ctx = getRequestContext();
  return {
    schoolId: entry.schoolId,
    actorId: ctx.userId ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    oldValues: toJson(entry.oldValues),
    newValues: toJson(entry.newValues),
    ipAddress: ctx.ipAddress ?? null,
    userAgent: ctx.userAgent ?? null,
  };
}

export async function listAuditLogs(schoolId: string, q: ListAuditLogsQuery): Promise<Paginated<unknown>> {
  const where: Prisma.AuditLogWhereInput = {
    schoolId,
    ...(q.entityType && { entityType: q.entityType }),
    ...(q.entityId && { entityId: q.entityId }),
    ...(q.actorId && { actorId: q.actorId }),
    ...(q.action && { action: q.action }),
  };
  const [items, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      include: { actor: { select: { id: true, email: true } } },
      orderBy: { createdAt: "desc" },
      ...pageArgs(q),
    }),
    prisma.auditLog.count({ where }),
  ]);
  return { items, meta: pageMeta(total, q) };
}

/**
 * Audit a setup change (years, classes, rooms, timetable…) after it is written.
 * shortcut: not in the change's transaction, because those repositories don't take one; a failed audit insert
 * after a successful change loses that entry. Move into the transaction if setup changes need a guaranteed trail.
 */
export const auditChange = (schoolId: string, action: string, entityType: string, entityId: string, oldValues?: unknown, newValues?: unknown) =>
  recordAudit({ schoolId, action, entityType, entityId, oldValues, newValues });
