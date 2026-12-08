/**
 * Pure ledger arithmetic (integer paisa, no database). An invoice's balance is never stored:
 * it is always charges + adjustments - (payments - refunds), from the rows themselves.
 */

export type Totals = { charges: number; adjustments: number; paid: number; refunded: number };
export type InvoiceStatus = "VOID" | "PAID" | "PARTIAL" | "UNPAID" | "OVERDUE";
export type AdjustmentKindValue = "DISCOUNT" | "SCHOLARSHIP" | "WAIVER" | "LATE_FEE" | "CORRECTION";

export const ZERO: Totals = { charges: 0, adjustments: 0, paid: 0, refunded: 0 };

/** What the family owes after adjustments. */
export const totalDue = (t: Totals) => t.charges + t.adjustments;
/** Money actually kept: payments minus refunds. */
export const netPaid = (t: Totals) => t.paid - t.refunded;
/** Still to pay; negative would mean overpaid, which the service never allows. */
export const balanceOf = (t: Totals) => totalDue(t) - netPaid(t);

export function statusOf(t: Totals, invoice: { voidedAt: Date | null; dueDate: Date }, now = new Date()): InvoiceStatus {
  if (invoice.voidedAt) return "VOID";
  if (balanceOf(t) <= 0) return "PAID"; // includes a fully waived invoice
  if (invoice.dueDate.getTime() < now.getTime()) return "OVERDUE";
  return netPaid(t) > 0 ? "PARTIAL" : "UNPAID";
}

/**
 * The stored, signed amount. Reductions (discount, scholarship, waiver) always lower the bill and
 * late fees always raise it, whatever sign the caller sends; only corrections take the sign given.
 */
export function signedAdjustment(kind: AdjustmentKindValue, amount: number): number {
  if (kind === "CORRECTION") return amount;
  return kind === "LATE_FEE" ? Math.abs(amount) : -Math.abs(amount);
}

const grouping = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** "Rs 1,50,000.00" (South Asian digit grouping); negatives as "-Rs 500.00". */
export const formatNpr = (paisa: number) => `${paisa < 0 ? "-" : ""}Rs ${grouping.format(Math.abs(paisa) / 100)}`;
