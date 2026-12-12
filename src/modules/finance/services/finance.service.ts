/**
 * Finance: price lists, invoices, adjustments, payments, refunds and reports.
 *
 * Integrity rules:
 * - Balances are computed from ledger rows (ledger.ts), never stored.
 * - Nothing is deleted: invoices are voided, payments corrected by refunds, adjustments by
 *   counter-adjustments. Every write is audited.
 * - Money-moving writes run in SERIALIZABLE transactions and re-read the ledger inside them, so
 *   two clerks can't both take the last rupee of a balance or refund a payment twice.
 * - Payments carry a client idempotency key: a retried submit returns the original payment.
 */
import { AppError } from "../../../utils/AppError.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import { pageArgs, pageMeta } from "../../../utils/pagination.js";
import { prisma, serializable, type Db } from "../../../lib/prisma.js";
import { publish, publishMany } from "../../../lib/events.js";
import { hasPermission } from "../../../middleware/auth/authorize.js";
import { auditChange, recordAudit, recordAudits } from "../../audit/services/audit.service.js";
import { assertUniqueIgnoringCase } from "../../../utils/unique.js";
import { assertCanViewStudent } from "../../student/services/student.service.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { localDay, localToday } from "../../../utils/localDay.js";
import { balanceOf, formatNpr, netPaid, signedAdjustment, statusOf, totalDue, ZERO, type Totals } from "./ledger.js";
import type {
  AdjustmentInput,
  CreateInvoiceInput,
  GenerateInvoicesInput,
  ListInvoicesQuery,
  PaymentInput,
} from "../validators/finance.validator.js";

// shortcut: repository layer folded in; these queries are finance-specific and used only here.

const conflictOnDuplicate = (what: string) => (error: unknown): never => {
  if (isPrismaError(error, "P2002")) throw new AppError("CONFLICT", `${what} already exists.`, 409);
  throw error;
};

// ─── Numbering ───────────────────────────────────────────────────────────────

/** Next "INV-2026-000042" style number; the counter row is locked by the update, so no gaps race. */
async function nextNumber(tx: Db, schoolId: string, prefix: "INV" | "RCT", at: Date) {
  const year = at.getUTCFullYear();
  const { value } = await tx.schoolCounter.upsert({
    where: { schoolId_key: { schoolId, key: `${prefix}:${year}` } },
    create: { schoolId, key: `${prefix}:${year}`, value: 1 },
    update: { value: { increment: 1 } },
  });
  return `${prefix}-${year}-${String(value).padStart(6, "0")}`;
}

// ─── Categories and price lists ──────────────────────────────────────────────

export const listCategories = (schoolId: string) => prisma.feeCategory.findMany({ where: { schoolId }, orderBy: { name: "asc" } });

const categoryNameFree = (schoolId: string, name: string | undefined, id?: string) =>
  assertUniqueIgnoringCase((m) => prisma.feeCategory.findFirst({ where: { schoolId, name: m, ...(id && { NOT: { id } }) }, select: { id: true } }), name, "A category with this name already exists.");

export async function createCategory(schoolId: string, data: { name: string; description?: string | null }) {
  await categoryNameFree(schoolId, data.name);
  const category = await prisma.feeCategory.create({ data: { schoolId, name: data.name, description: data.description ?? null } }).catch(conflictOnDuplicate("A category with this name"));
  await auditChange(schoolId, "fee_category.create", "FeeCategory", category.id, undefined, data);
  return category;
}

export async function updateCategory(schoolId: string, id: string, data: { name?: string; description?: string | null }) {
  const before = await prisma.feeCategory.findFirst({ where: { id, schoolId }, select: { name: true, description: true } });
  if (!before) throw new AppError("NOT_FOUND", "Fee category not found.", 404);
  await categoryNameFree(schoolId, data.name, id);
  await prisma.feeCategory.updateMany({ where: { id, schoolId }, data }).catch(conflictOnDuplicate("A category with this name"));
  await auditChange(schoolId, "fee_category.update", "FeeCategory", id, before, data);
  return prisma.feeCategory.findFirstOrThrow({ where: { id, schoolId } });
}

const structureInclude = { grade: { select: { id: true, name: true, level: true } }, category: { select: { id: true, name: true } } } satisfies Prisma.FeeStructureInclude;

export const listStructures = (schoolId: string, academicYearId: string) =>
  prisma.feeStructure.findMany({
    where: { schoolId, academicYearId },
    include: structureInclude,
    orderBy: [{ grade: { level: "asc" } }, { category: { name: "asc" } }, { label: "asc" }],
  });

export async function createStructure(schoolId: string, data: { academicYearId: string; gradeId: string; feeCategoryId: string; label: string; amount: number; ridersOnly?: boolean }) {
  const [year, grade, category] = await Promise.all([
    prisma.academicYear.findFirst({ where: { id: data.academicYearId, schoolId }, select: { id: true } }),
    prisma.grade.findFirst({ where: { id: data.gradeId, schoolId }, select: { id: true } }),
    prisma.feeCategory.findFirst({ where: { id: data.feeCategoryId, schoolId }, select: { id: true } }),
  ]);
  if (!year || !grade || !category) throw new AppError("NOT_FOUND", "Academic year, grade or category not found.", 404);
  const line = await prisma.feeStructure.create({ data: { schoolId, ...data }, include: structureInclude }).catch(conflictOnDuplicate("That fee line for this grade"));
  await auditChange(schoolId, "fee_structure.create", "FeeStructure", line.id, undefined, { grade: line.grade.name, category: line.category.name, label: line.label, amount: line.amount, ridersOnly: line.ridersOnly });
  return line;
}

export async function updateStructure(schoolId: string, id: string, data: { label?: string; amount?: number; ridersOnly?: boolean }) {
  const before = await prisma.feeStructure.findFirst({ where: { id, schoolId } });
  if (!before) throw new AppError("NOT_FOUND", "Fee line not found.", 404);
  // Issued invoices keep their own copies of the amounts; this only changes future billing.
  return prisma
    .$transaction(async (tx) => {
      const updated = await tx.feeStructure.update({ where: { id, schoolId }, data, include: structureInclude });
      await recordAudit({ schoolId, action: "fee_structure.update", entityType: "FeeStructure", entityId: id, oldValues: { label: before.label, amount: before.amount, ridersOnly: before.ridersOnly }, newValues: data }, tx);
      return updated;
    })
    .catch(conflictOnDuplicate("That fee line for this grade"));
}

export async function deleteStructure(schoolId: string, id: string) {
  // A price-list line is a template, not a ledger row: removing it never touches issued invoices.
  const before = await prisma.feeStructure.findFirst({ where: { id, schoolId }, include: structureInclude });
  const { count } = await prisma.feeStructure.deleteMany({ where: { id, schoolId } });
  if (!count || !before) throw new AppError("NOT_FOUND", "Fee line not found.", 404);
  await auditChange(schoolId, "fee_structure.delete", "FeeStructure", id, { grade: before.grade.name, category: before.category.name, label: before.label, amount: before.amount });
}

// ─── Ledger reads ────────────────────────────────────────────────────────────

async function totalsFor(db: Db, invoiceIds: string[]): Promise<Map<string, Totals>> {
  const map = new Map<string, Totals>(invoiceIds.map((id) => [id, { ...ZERO }]));
  if (!invoiceIds.length) return map;
  // Sequential: `db` is often a transaction, whose single connection must not run queries concurrently.
  const items = await db.invoiceItem.groupBy({ by: ["invoiceId"], where: { invoiceId: { in: invoiceIds } }, _sum: { amount: true } });
  const adjustments = await db.invoiceAdjustment.groupBy({ by: ["invoiceId"], where: { invoiceId: { in: invoiceIds } }, _sum: { amount: true } });
  const payments = await db.payment.findMany({ where: { invoiceId: { in: invoiceIds } }, select: { invoiceId: true, amount: true, refunds: { select: { amount: true } } } });
  for (const r of items) map.get(r.invoiceId)!.charges = r._sum.amount ?? 0;
  for (const r of adjustments) map.get(r.invoiceId)!.adjustments = r._sum.amount ?? 0;
  for (const p of payments) {
    const t = map.get(p.invoiceId)!;
    t.paid += p.amount;
    t.refunded += p.refunds.reduce((sum, r) => sum + r.amount, 0);
  }
  return map;
}

const summarize = (t: Totals, invoice: { voidedAt: Date | null; dueDate: Date }) => ({
  charges: t.charges,
  adjustments: t.adjustments,
  totalDue: totalDue(t),
  paid: t.paid,
  refunded: t.refunded,
  netPaid: netPaid(t),
  balance: invoice.voidedAt ? 0 : balanceOf(t),
  status: statusOf(t, invoice),
});

const studentSelect = {
  id: true,
  firstName: true,
  lastName: true,
  admissionNumber: true,
  enrollments: { select: { academicYearId: true, status: true, section: { select: { name: true, grade: { select: { name: true } } } } } },
} satisfies Prisma.StudentSelect;

type StudentRow = Prisma.StudentGetPayload<{ select: typeof studentSelect }>;
const studentView = (s: StudentRow, academicYearId: string) => {
  const inYear = s.enrollments.filter((e) => e.academicYearId === academicYearId);
  const e = inYear.find((x) => x.status === "ACTIVE") ?? inYear[0];
  return { id: s.id, name: `${s.firstName} ${s.lastName}`, admissionNumber: s.admissionNumber, className: e ? `${e.section.grade.name} – ${e.section.name}` : null };
};

async function getInvoiceRow(db: Db, schoolId: string, id: string) {
  const invoice = await db.invoice.findFirst({ where: { id, schoolId } });
  if (!invoice) throw new AppError("NOT_FOUND", "Invoice not found.", 404);
  return invoice;
}

export async function getInvoice(schoolId: string, id: string, db: Db = prisma) {
  const inv = await db.invoice.findFirst({
    where: { id, schoolId },
    include: {
      student: { select: studentSelect },
      academicYear: { select: { id: true, name: true } },
      items: { include: { category: { select: { id: true, name: true } } }, orderBy: { id: "asc" } },
      adjustments: { orderBy: { createdAt: "asc" } },
      payments: { include: { refunds: { orderBy: { refundedAt: "asc" } } }, orderBy: { receivedAt: "asc" } },
    },
  });
  if (!inv) throw new AppError("NOT_FOUND", "Invoice not found.", 404);
  const totals = (await totalsFor(db, [inv.id])).get(inv.id)!;
  const { student, payments, adjustments, ...rest } = inv;
  return {
    ...rest,
    // `adjustments` is the summed total from summarize(); the rows travel under their own name.
    adjustmentRows: adjustments,
    student: studentView(student, inv.academicYearId),
    payments: payments.map((p) => ({ ...p, refunded: p.refunds.reduce((s, r) => s + r.amount, 0) })),
    ...summarize(totals, inv),
  };
}

// ─── Invoices ────────────────────────────────────────────────────────────────

async function assertEnrolledInYear(schoolId: string, studentId: string, academicYearId: string) {
  const ok = await prisma.enrollment.findFirst({ where: { schoolId, studentId, academicYearId }, select: { id: true } });
  if (!ok) throw new AppError("BAD_REQUEST", "The student is not enrolled in that academic year.", 400);
}

/** Inside a transaction: number the invoice, write it with its items, emit and audit. */
async function issue(
  tx: Db,
  schoolId: string,
  data: { studentId: string; academicYearId: string; title: string; dueDate: Date; batchKey?: string; items: { description: string; amount: number; feeCategoryId?: string | null }[] }
) {
  const number = await nextNumber(tx, schoolId, "INV", localToday());
  const invoice = await tx.invoice.create({
    data: {
      schoolId,
      studentId: data.studentId,
      academicYearId: data.academicYearId,
      number,
      title: data.title,
      dueDate: data.dueDate,
      batchKey: data.batchKey ?? null,
      items: { create: data.items.map((i) => ({ schoolId, description: i.description, amount: i.amount, feeCategoryId: i.feeCategoryId ?? null })) },
    },
  });
  await publish(tx, "invoice.issued", { schoolId, invoiceId: invoice.id });
  await recordAudit({ schoolId, action: "invoice.issue", entityType: "Invoice", entityId: invoice.id, newValues: { number, title: data.title, items: data.items } }, tx);
  return invoice;
}

export async function createInvoice(schoolId: string, data: CreateInvoiceInput) {
  await assertEnrolledInYear(schoolId, data.studentId, data.academicYearId);
  const categoryIds = [...new Set(data.items.flatMap((i) => (i.feeCategoryId ? [i.feeCategoryId] : [])))];
  if (categoryIds.length && (await prisma.feeCategory.count({ where: { schoolId, id: { in: categoryIds } } })) !== categoryIds.length) {
    throw new AppError("NOT_FOUND", "Fee category not found.", 404);
  }
  const invoice = await serializable((tx) => issue(tx, schoolId, data));
  return getInvoice(schoolId, invoice.id);
}

/** Who a batch would bill and for what: every active student of the grades, minus those already billed under this title. */
async function planInvoices(schoolId: string, data: GenerateInvoicesInput) {
  const structures = await prisma.feeStructure.findMany({
    where: { schoolId, academicYearId: data.academicYearId, gradeId: { in: data.gradeIds }, ...(data.labels?.length && { label: { in: data.labels } }) },
    include: { category: { select: { name: true } } },
    orderBy: [{ category: { name: "asc" } }, { label: "asc" }],
  });
  if (!structures.length) throw new AppError("BAD_REQUEST", "No fee lines match those grades and labels in that year.", 400);

  const enrollments = await prisma.enrollment.findMany({
    where: { schoolId, academicYearId: data.academicYearId, status: "ACTIVE", section: { gradeId: { in: data.gradeIds } } },
    select: { studentId: true, section: { select: { gradeId: true } } },
  });
  const studentIds = enrollments.map((e) => e.studentId);
  const batchKey = `${data.academicYearId}:${data.title.toLowerCase()}`;
  const [billedRows, riderRows] = await Promise.all([
    prisma.invoice.findMany({ where: { schoolId, batchKey, studentId: { in: studentIds } }, select: { studentId: true } }),
    prisma.transportRider.findMany({ where: { schoolId, studentId: { in: studentIds } }, select: { studentId: true } }),
  ]);
  const billed = new Set(billedRows.map((i) => i.studentId));
  const riders = new Set(riderRows.map((r) => r.studentId));

  let skipped = 0;
  const plan: { studentId: string; items: { description: string; amount: number; feeCategoryId: string }[] }[] = [];
  for (const e of enrollments) {
    // Riders-only lines (transport) skip students who don't ride a route.
    const lines = structures.filter((s) => s.gradeId === e.section.gradeId && (!s.ridersOnly || riders.has(e.studentId)));
    if (billed.has(e.studentId) || !lines.length) {
      skipped++;
      continue;
    }
    plan.push({ studentId: e.studentId, items: lines.map((s) => ({ description: `${s.category.name}: ${s.label}`, amount: s.amount, feeCategoryId: s.feeCategoryId })) });
  }
  return { plan, skipped, batchKey };
}

/** What generating would do, without issuing anything. */
export async function previewInvoices(schoolId: string, data: GenerateInvoicesInput) {
  const { plan, skipped } = await planInvoices(schoolId, data);
  return { students: plan.length, total: plan.reduce((sum, p) => sum + p.items.reduce((a, i) => a + i.amount, 0), 0), skipped };
}

/**
 * Bill every active student of the chosen grades from the year's price list. Idempotent per
 * (year, title): students already billed under that title are skipped, so a re-run after a
 * partial failure only fills the gaps.
 */
// shortcut: runs in the request, one small transaction per student (fine for a few thousand students); move to a queued job for larger schools.
export async function generateInvoices(schoolId: string, data: GenerateInvoicesInput) {
  const { plan, skipped: alreadyBilled, batchKey } = await planInvoices(schoolId, data);
  let created = 0;
  let skipped = alreadyBilled;
  for (const p of plan) {
    try {
      await serializable((tx) =>
        issue(tx, schoolId, { studentId: p.studentId, academicYearId: data.academicYearId, title: data.title, dueDate: data.dueDate, batchKey, items: p.items })
      );
      created++;
    } catch (error) {
      if (!isPrismaError(error, "P2002")) throw error; // a concurrent run billed this student first
      skipped++;
    }
  }
  return { created, skipped };
}

const listInclude = { student: { select: studentSelect } } satisfies Prisma.InvoiceInclude;
type ListRow = Prisma.InvoiceGetPayload<{ include: typeof listInclude }>;
const listItem = (r: ListRow, t: Totals) => ({
  id: r.id,
  number: r.number,
  title: r.title,
  issuedAt: r.issuedAt,
  dueDate: r.dueDate,
  voidedAt: r.voidedAt,
  student: studentView(r.student, r.academicYearId),
  ...summarize(t, r),
});

/** Every invoice matching `where` with its ledger totals, in id order, one batch at a time: no cap, flat memory. */
export async function* invoiceSummaries(where: Prisma.InvoiceWhereInput, batch = 1000) {
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.invoice.findMany({ where, include: listInclude, orderBy: { id: "asc" }, take: batch, ...(cursor && { skip: 1, cursor: { id: cursor } }) });
    const totals = await totalsFor(prisma, rows.map((r) => r.id));
    for (const r of rows) yield listItem(r, totals.get(r.id)!);
    if (rows.length < batch) return;
    cursor = rows[rows.length - 1]!.id;
  }
}

export async function listInvoices(schoolId: string, q: ListInvoicesQuery) {
  const where: Prisma.InvoiceWhereInput = {
    schoolId,
    ...(q.academicYearId && { academicYearId: q.academicYearId }),
    ...(q.studentId && { studentId: q.studentId }),
    ...(q.gradeId && { student: { enrollments: { some: { section: { gradeId: q.gradeId }, ...(q.academicYearId && { academicYearId: q.academicYearId }) } } } }),
    ...(q.search && {
      OR: [
        { number: { contains: q.search, mode: "insensitive" } },
        { student: { firstName: { contains: q.search, mode: "insensitive" } } },
        { student: { lastName: { contains: q.search, mode: "insensitive" } } },
        { student: { admissionNumber: { contains: q.search, mode: "insensitive" } } },
      ],
    }),
    ...(q.status === "VOID" && { voidedAt: { not: null } }),
    ...(q.status && q.status !== "VOID" && { voidedAt: null }),
  };
  // VOID is a column, so like "no filter" it pages in the database with an exact total.
  if (!q.status || q.status === "VOID") {
    const [rows, total] = await Promise.all([
      prisma.invoice.findMany({ where, include: listInclude, orderBy: [{ issuedAt: "desc" }, { number: "desc" }], ...pageArgs(q) }),
      prisma.invoice.count({ where }),
    ]);
    const totals = await totalsFor(prisma, rows.map((r) => r.id));
    return { items: rows.map((r) => listItem(r, totals.get(r.id)!)), meta: pageMeta(total, q) };
  }
  // shortcut: the other statuses are derived from the ledger, so they scan every matching invoice in batches; add a balance view in SQL if that gets slow.
  const matching: ReturnType<typeof listItem>[] = [];
  for await (const r of invoiceSummaries(where)) if (r.status === q.status) matching.push(r);
  matching.sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime() || b.number.localeCompare(a.number));
  const start = (q.page - 1) * q.pageSize;
  return { items: matching.slice(start, start + q.pageSize), meta: pageMeta(matching.length, q) };
}

export async function addAdjustment(schoolId: string, invoiceId: string, data: AdjustmentInput) {
  const amount = signedAdjustment(data.kind, data.amount);
  await serializable(async (tx) => {
    const inv = await getInvoiceRow(tx, schoolId, invoiceId);
    if (inv.voidedAt) throw new AppError("CONFLICT", "This invoice is void.", 409);
    const t = (await totalsFor(tx, [invoiceId])).get(invoiceId)!;
    const after = totalDue(t) + amount;
    if (after < 0) throw new AppError("BAD_REQUEST", `That would take the invoice below zero (it totals ${formatNpr(totalDue(t))}).`, 400);
    if (after < netPaid(t)) throw new AppError("CONFLICT", `${formatNpr(netPaid(t))} has already been paid; refund first before reducing the invoice below that.`, 409);
    const adj = await tx.invoiceAdjustment.create({ data: { schoolId, invoiceId, kind: data.kind, amount, reason: data.reason } });
    await recordAudit({ schoolId, action: "invoice.adjust", entityType: "Invoice", entityId: invoiceId, newValues: { adjustmentId: adj.id, kind: data.kind, amount, reason: data.reason } }, tx);
  });
  return getInvoice(schoolId, invoiceId);
}

export async function voidInvoice(schoolId: string, invoiceId: string, reason: string) {
  await serializable(async (tx) => {
    const inv = await getInvoiceRow(tx, schoolId, invoiceId);
    if (inv.voidedAt) throw new AppError("CONFLICT", "This invoice is already void.", 409);
    const t = (await totalsFor(tx, [invoiceId])).get(invoiceId)!;
    if (netPaid(t) > 0) throw new AppError("CONFLICT", `${formatNpr(netPaid(t))} has been paid on this invoice; refund it before voiding.`, 409);
    await tx.invoice.update({ where: { id: invoiceId, schoolId }, data: { voidedAt: new Date(), voidReason: reason } });
    await recordAudit({ schoolId, action: "invoice.void", entityType: "Invoice", entityId: invoiceId, newValues: { reason } }, tx);
  });
  return getInvoice(schoolId, invoiceId);
}

// ─── Payments and refunds ────────────────────────────────────────────────────

/** Calendar date at UTC midnight: receipts and reports work in whole school days. */
const toDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export async function recordPayment(schoolId: string, invoiceId: string, data: PaymentInput): Promise<{ payment: { id: string }; replayed: boolean }> {
  const replay = async () => {
    const existing = await prisma.payment.findUnique({ where: { schoolId_idempotencyKey: { schoolId, idempotencyKey: data.idempotencyKey } } });
    if (!existing) return null;
    if (existing.invoiceId !== invoiceId || existing.amount !== data.amount) {
      throw new AppError("CONFLICT", "This payment key was already used for a different payment.", 409);
    }
    return { payment: existing, replayed: true };
  };
  const earlier = await replay();
  if (earlier) return earlier;

  try {
    const payment = await serializable(async (tx) => {
      const inv = await getInvoiceRow(tx, schoolId, invoiceId);
      if (inv.voidedAt) throw new AppError("CONFLICT", "This invoice is void.", 409);
      const balance = balanceOf((await totalsFor(tx, [invoiceId])).get(invoiceId)!);
      if (balance <= 0) throw new AppError("CONFLICT", "This invoice is already paid in full.", 409);
      if (data.amount > balance) throw new AppError("BAD_REQUEST", `That is more than the balance of ${formatNpr(balance)}.`, 400);

      const receivedAt = toDay(data.receivedAt ?? localToday());
      const p = await tx.payment.create({
        data: {
          schoolId,
          invoiceId,
          receiptNumber: await nextNumber(tx, schoolId, "RCT", receivedAt),
          amount: data.amount,
          method: data.method,
          reference: data.reference ?? null,
          note: data.note ?? null,
          receivedAt,
          idempotencyKey: data.idempotencyKey,
        },
      });
      await publish(tx, "payment.received", { schoolId, paymentId: p.id });
      await recordAudit({ schoolId, action: "payment.record", entityType: "Payment", entityId: p.id, newValues: { invoiceId, receiptNumber: p.receiptNumber, amount: p.amount, method: p.method } }, tx);
      return p;
    });
    return { payment, replayed: false };
  } catch (error) {
    // Two identical submits raced: the loser hands back the winner's payment.
    if (isPrismaError(error, "P2002")) {
      const raced = await replay();
      if (raced) return raced;
    }
    throw error;
  }
}

export async function refundPayment(schoolId: string, paymentId: string, data: { amount: number; reason: string }) {
  const invoiceId = await serializable(async (tx) => {
    const p = await tx.payment.findFirst({ where: { id: paymentId, schoolId }, include: { refunds: { select: { amount: true } } } });
    if (!p) throw new AppError("NOT_FOUND", "Payment not found.", 404);
    const left = p.amount - p.refunds.reduce((s, r) => s + r.amount, 0);
    if (data.amount > left) throw new AppError("BAD_REQUEST", `Only ${formatNpr(left)} of this payment can still be refunded.`, 400);
    const r = await tx.refund.create({ data: { schoolId, paymentId, amount: data.amount, reason: data.reason } });
    await recordAudit({ schoolId, action: "payment.refund", entityType: "Payment", entityId: paymentId, newValues: { refundId: r.id, amount: data.amount, reason: data.reason } }, tx);
    return p.invoiceId;
  });
  return getInvoice(schoolId, invoiceId);
}

/** Staff with fee.list, or the student's own family (fee.read checked by the route). */
export async function getPaymentForViewer(schoolId: string, userId: string, paymentId: string) {
  const p = await prisma.payment.findFirst({
    where: { id: paymentId, schoolId },
    include: { refunds: true, invoice: { select: { id: true, number: true, title: true, academicYearId: true, studentId: true, student: { select: studentSelect } } } },
  });
  if (!p) throw new AppError("NOT_FOUND", "Payment not found.", 404);
  if (!(await hasPermission(schoolId, userId, "fee.list"))) await assertCanViewStudent(schoolId, userId, p.invoice.studentId);
  const school = await prisma.school.findUniqueOrThrow({ where: { id: schoolId }, select: { name: true } });
  const invoice = await getInvoice(schoolId, p.invoice.id);
  return { payment: p, school: school.name, student: studentView(p.invoice.student, p.invoice.academicYearId), invoice };
}

// ─── Family view ─────────────────────────────────────────────────────────────

export async function studentStatement(schoolId: string, userId: string, studentId: string) {
  await assertCanViewStudent(schoolId, userId, studentId);
  const ids = (await prisma.invoice.findMany({ where: { schoolId, studentId }, select: { id: true }, orderBy: { issuedAt: "desc" } })).map((i) => i.id);
  const invoices = await Promise.all(ids.map((id) => getInvoice(schoolId, id)));
  const open = invoices.filter((i) => !i.voidedAt);
  return {
    invoices,
    totalDue: open.reduce((s, i) => s + i.totalDue, 0),
    netPaid: open.reduce((s, i) => s + i.netPaid, 0),
    balance: open.reduce((s, i) => s + i.balance, 0),
    overdue: open.filter((i) => i.status === "OVERDUE").reduce((s, i) => s + i.balance, 0),
  };
}

// ─── Reports ─────────────────────────────────────────────────────────────────

/** Money in and out by day and by method over [from, to] (whole days). */
export async function collectionReport(schoolId: string, from: string, to: string) {
  const start = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(new Date(`${to}T00:00:00.000Z`).getTime() + 86_400_000);
  const [payments, nearbyRefunds] = await Promise.all([
    prisma.payment.findMany({ where: { schoolId, receivedAt: { gte: start, lt: end } }, select: { amount: true, method: true, receivedAt: true } }),
    // Refunds are timestamps, not dates: fetch a day either side, then keep the school-local dates in range.
    prisma.refund.findMany({ where: { schoolId, refundedAt: { gte: new Date(start.getTime() - 86_400_000), lt: new Date(end.getTime() + 86_400_000) } }, select: { amount: true, refundedAt: true } }),
  ]);
  const refunds = nearbyRefunds.filter((r) => localDay(r.refundedAt) >= from && localDay(r.refundedAt) <= to);
  const days = new Map<string, { date: string; received: number; refunded: number; count: number }>();
  const dayOf = (d: Date) => d.toISOString().slice(0, 10); // payments store a calendar date at UTC midnight
  const bucket = (date: string) => days.get(date) ?? days.set(date, { date, received: 0, refunded: 0, count: 0 }).get(date)!;
  const byMethod: Record<string, number> = {};
  for (const p of payments) {
    const b = bucket(dayOf(p.receivedAt));
    b.received += p.amount;
    b.count++;
    byMethod[p.method] = (byMethod[p.method] ?? 0) + p.amount;
  }
  for (const r of refunds) bucket(localDay(r.refundedAt)).refunded += r.amount;
  const received = payments.reduce((s, p) => s + p.amount, 0);
  const refunded = refunds.reduce((s, r) => s + r.amount, 0);
  return { from, to, received, refunded, net: received - refunded, payments: payments.length, byMethod, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) };
}

/** Who owes what in a year, most owed first; overdue is the part on invoices past their due date. */
export async function outstandingReport(schoolId: string, academicYearId: string, gradeId?: string) {
  const invoices = await prisma.invoice.findMany({
    where: {
      schoolId,
      academicYearId,
      voidedAt: null,
      ...(gradeId && { student: { enrollments: { some: { academicYearId, section: { gradeId } } } } }),
    },
    select: { id: true, dueDate: true, voidedAt: true, student: { select: studentSelect } },
  });
  const totals = await totalsFor(prisma, invoices.map((i) => i.id));
  const byStudent = new Map<string, { student: ReturnType<typeof studentView>; invoices: number; totalDue: number; netPaid: number; balance: number; overdue: number }>();
  for (const inv of invoices) {
    const t = totals.get(inv.id)!;
    const row = byStudent.get(inv.student.id) ?? { student: studentView(inv.student, academicYearId), invoices: 0, totalDue: 0, netPaid: 0, balance: 0, overdue: 0 };
    row.invoices++;
    row.totalDue += totalDue(t);
    row.netPaid += netPaid(t);
    row.balance += balanceOf(t);
    if (statusOf(t, inv) === "OVERDUE") row.overdue += balanceOf(t);
    byStudent.set(inv.student.id, row);
  }
  const rows = [...byStudent.values()].filter((r) => r.balance > 0).sort((a, b) => b.balance - a.balance || a.student.name.localeCompare(b.student.name));
  const all = [...byStudent.values()];
  return {
    billed: all.reduce((s, r) => s + r.totalDue, 0),
    collected: all.reduce((s, r) => s + r.netPaid, 0),
    outstanding: rows.reduce((s, r) => s + r.balance, 0),
    overdue: rows.reduce((s, r) => s + r.overdue, 0),
    students: rows,
  };
}

// ─── Reminders ───────────────────────────────────────────────────────────────

/**
 * Remind families about unpaid invoices. Voided and settled invoices are skipped; notifications go
 * through the outbox (in-app and email by each guardian's preference) and dedupe per invoice per day.
 */
export async function sendReminders(schoolId: string, target: { invoiceIds?: string[]; studentIds?: string[] }, now = new Date()) {
  const given = [...new Set(target.invoiceIds ?? [])];
  const found = given.length ? await prisma.invoice.findMany({ where: { schoolId, id: { in: given } }, select: { id: true } }) : [];
  if (found.length !== given.length) throw new AppError("NOT_FOUND", "One or more invoices were not found.", 404);
  const ofStudents = target.studentIds?.length
    ? await prisma.invoice.findMany({ where: { schoolId, studentId: { in: target.studentIds }, voidedAt: null }, select: { id: true } })
    : [];
  const ids = [...new Set([...given, ...ofStudents.map((i) => i.id)])];
  const invoices = await prisma.invoice.findMany({ where: { schoolId, id: { in: ids } }, select: { id: true, voidedAt: true, dueDate: true } });
  const totals = await totalsFor(prisma, ids);
  const day = localDay(now);
  // Families get one reminder per invoice per day; leave out today's repeats so `sent` is honest.
  const remindedToday = ids.length
    ? await prisma.$queryRaw<{ id: string }[]>`SELECT DISTINCT payload->>'invoiceId' AS id FROM "OutboxEvent" WHERE type = 'invoice.reminder' AND payload->>'day' = ${day} AND payload->>'invoiceId' = ANY(${ids})`
    : [];
  const already = new Set(remindedToday.map((r) => r.id));
  const due = invoices.filter((inv) => !inv.voidedAt && !already.has(inv.id) && balanceOf(totals.get(inv.id)!) > 0);
  await prisma.$transaction(async (tx) => {
    await publishMany(tx, "invoice.reminder", due.map((inv) => ({ schoolId, invoiceId: inv.id, balance: balanceOf(totals.get(inv.id)!), day })));
    const batch = due.length;
    await recordAudits(due.map((inv) => ({ schoolId, action: "invoice.remind", entityType: "Invoice", entityId: inv.id, newValues: { balance: balanceOf(totals.get(inv.id)!), day, batch } })), tx);
  });
  return { sent: due.length, skipped: ids.length - due.length };
}
