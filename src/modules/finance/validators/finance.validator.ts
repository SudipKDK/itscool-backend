import { z } from "zod";
import { id, isoDate, name, optionalText } from "../../../utils/validators.js";
import { paginationQuery } from "../../../utils/pagination.js";

/** Integer paisa. Capped at Rs 1 crore per row: far above any fee, well inside a 32-bit column. */
const paisa = z.number().int("Amounts are whole paisa").positive("Must be more than 0").max(1_000_000_000, "Amount too large");
const ADJUSTMENTS = ["DISCOUNT", "SCHOLARSHIP", "WAIVER", "LATE_FEE", "CORRECTION"] as const;
const METHODS = ["CASH", "BANK_TRANSFER", "CHEQUE", "CARD", "OTHER"] as const;
export const INVOICE_STATUSES = ["VOID", "PAID", "PARTIAL", "UNPAID", "OVERDUE"] as const;

export const categorySchema = z.object({ body: z.object({ name: name(100), description: optionalText(300) }) });
export const updateCategorySchema = z.object({
  params: z.object({ id: id("category ID") }),
  body: z.object({ name: name(100).optional(), description: optionalText(300) }),
});

export const structureSchema = z.object({
  body: z.object({ academicYearId: id("academic year ID"), gradeId: id("grade ID"), feeCategoryId: id("category ID"), label: name(100), amount: paisa, ridersOnly: z.boolean().default(false) }),
});
export const updateStructureSchema = z.object({
  params: z.object({ id: id("fee structure ID") }),
  body: z.object({ label: name(100).optional(), amount: paisa.optional(), ridersOnly: z.boolean().optional() }),
});
export const listStructuresSchema = z.object({ query: z.object({ academicYearId: id("academic year ID") }) });

export const createInvoiceSchema = z.object({
  body: z.object({
    studentId: id("student ID"),
    academicYearId: id("academic year ID"),
    title: name(200),
    dueDate: isoDate,
    items: z.array(z.object({ description: name(200), amount: paisa, feeCategoryId: id("category ID").nullish() })).min(1).max(50),
  }),
});

export const generateInvoicesSchema = z.object({
  body: z.object({
    academicYearId: id("academic year ID"),
    gradeIds: z.array(id("grade ID")).min(1).max(50),
    // Which price-list lines to bill, by label (e.g. only "Term 1 tuition"); omit for every line.
    labels: z.array(name(100)).max(50).optional(),
    title: name(200),
    dueDate: isoDate,
  }),
});

export const listInvoicesSchema = z.object({
  query: paginationQuery.extend({
    academicYearId: id("academic year ID").optional(),
    studentId: id("student ID").optional(),
    gradeId: id("grade ID").optional(),
    status: z.enum(INVOICE_STATUSES).optional(),
    search: z.string().trim().max(100).optional(), // invoice number or student name
  }),
});

export const adjustmentSchema = z.object({
  params: z.object({ id: id("invoice ID") }),
  body: z
    .object({ kind: z.enum(ADJUSTMENTS), amount: z.number().int().refine((n) => n !== 0, "Cannot be 0").refine((n) => Math.abs(n) <= 1_000_000_000, "Amount too large"), reason: name(300) })
    .refine((b) => b.kind === "CORRECTION" || b.amount > 0, { message: "Give a positive amount; the kind decides the direction", path: ["amount"] }),
});

export const remindersSchema = z.object({
  body: z
    .object({
      invoiceIds: z.array(id("invoice ID")).max(500).optional(),
      // Every unpaid invoice of these students: what the dues list works with.
      studentIds: z.array(id("student ID")).max(500).optional(),
    })
    .refine((b) => (b.invoiceIds?.length ?? 0) + (b.studentIds?.length ?? 0) > 0, "Choose at least one invoice or student"),
});

export const voidSchema = z.object({ params: z.object({ id: id("invoice ID") }), body: z.object({ reason: name(300) }) });

export const paymentSchema = z.object({
  params: z.object({ id: id("invoice ID") }),
  body: z.object({
    amount: paisa,
    method: z.enum(METHODS),
    reference: optionalText(100),
    note: optionalText(300),
    // A day of slack: a school ahead of UTC is already on "tomorrow" while the server isn't.
    receivedAt: isoDate.refine((d) => d.getTime() <= Date.now() + 86_400_000, "Can't be in the future").optional(),
    idempotencyKey: z.string().trim().min(8).max(100).regex(/^[\w-]+$/, "Letters, digits, _ and - only"),
  }),
});

export const refundSchema = z.object({ params: z.object({ id: id("payment ID") }), body: z.object({ amount: paisa, reason: name(300) }) });

const day = z.iso.date("Use YYYY-MM-DD");
export const collectionReportSchema = z.object({
  query: z.object({ from: day, to: day }).refine((q) => q.from <= q.to, { message: "'from' must be on or before 'to'", path: ["from"] }),
});
export const outstandingReportSchema = z.object({ query: z.object({ academicYearId: id("academic year ID"), gradeId: id("grade ID").optional() }) });

export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>["body"];
export type GenerateInvoicesInput = z.infer<typeof generateInvoicesSchema>["body"];
export type ListInvoicesQuery = z.infer<typeof listInvoicesSchema>["query"];
export type AdjustmentInput = z.infer<typeof adjustmentSchema>["body"];
export type PaymentInput = z.infer<typeof paymentSchema>["body"];
