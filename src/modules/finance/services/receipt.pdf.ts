/**
 * Payment receipt PDF (A5). Rendered on demand: a payment row never changes, and refunds against
 * it are listed, so re-downloading always shows the receipt's current truth.
 */
import PDFDocument from "pdfkit";
import { formatNpr } from "./ledger.js";

export type ReceiptPdfData = {
  school: string;
  receiptNumber: string;
  receivedAt: Date;
  amount: number;
  method: string;
  reference: string | null;
  note: string | null;
  student: { name: string; admissionNumber: string | null; className: string | null };
  invoice: { number: string; title: string; totalDue: number; netPaid: number; balance: number };
  refunds: { amount: number; reason: string; refundedAt: Date }[];
};

const INK = "#18181b";
const MUTED = "#71717a";
const LINE = "#d4d4d8";
const ACCENT = "#2f6b4f";
const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const METHOD: Record<string, string> = { CASH: "Cash", BANK_TRANSFER: "Bank transfer", CHEQUE: "Cheque", CARD: "Card", OTHER: "Other" };

// shortcut: built-in Helvetica only covers Latin script; embed a Unicode font if names use other scripts.
export function renderReceipt(d: ReceiptPdfData, now = new Date()): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A5", margin: 36, info: { Title: `Receipt ${d.receiptNumber}`, Author: d.school, Subject: "Payment receipt" } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const rule = (y = doc.y) => doc.moveTo(left, y).lineTo(left + width, y).strokeColor(LINE).lineWidth(0.75).stroke();
  const pair = (label: string, value: string, bold = false) => {
    const y = doc.y;
    doc.fillColor(MUTED).font("Helvetica").fontSize(9).text(label, left, y, { width: width * 0.4 });
    doc.fillColor(INK).font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9).text(value, left + width * 0.4, y, { width: width * 0.6, align: "right" });
    doc.moveDown(0.45);
  };

  doc.fillColor(ACCENT).font("Helvetica-Bold").fontSize(15).text(d.school, left, 36, { width });
  doc.fillColor(INK).font("Helvetica").fontSize(11).text("Payment receipt", { width });
  doc.moveDown(0.6);
  rule();
  doc.moveDown(0.6);

  pair("Receipt no.", d.receiptNumber);
  pair("Date", day(d.receivedAt));
  pair("Student", d.student.name);
  if (d.student.admissionNumber) pair("Admission no.", d.student.admissionNumber);
  if (d.student.className) pair("Class", d.student.className);
  pair("Invoice", `${d.invoice.number} · ${d.invoice.title}`);
  pair("Method", METHOD[d.method] ?? d.method);
  if (d.reference) pair("Reference", d.reference);
  if (d.note) pair("Note", d.note);

  doc.moveDown(0.4);
  const boxY = doc.y;
  doc.rect(left, boxY, width, 44).fill("#f4f4f5");
  doc.fillColor(MUTED).font("Helvetica").fontSize(8).text("AMOUNT RECEIVED", left + 12, boxY + 8, { width: width - 24 });
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(18).text(formatNpr(d.amount), left + 12, boxY + 18, { width: width - 24 });
  doc.y = boxY + 56;

  if (d.refunds.length) {
    doc.fillColor(MUTED).font("Helvetica").fontSize(8).text("REFUNDED FROM THIS PAYMENT", left, doc.y, { width });
    doc.moveDown(0.3);
    for (const r of d.refunds) pair(`${day(r.refundedAt)} · ${r.reason}`, `-${formatNpr(r.amount)}`);
    doc.moveDown(0.3);
  }

  rule();
  doc.moveDown(0.6);
  pair("Invoice total", formatNpr(d.invoice.totalDue));
  pair("Paid to date", formatNpr(d.invoice.netPaid));
  pair("Balance remaining", formatNpr(d.invoice.balance), true);

  const footY = doc.page.height - doc.page.margins.bottom - 14;
  doc.fillColor(MUTED).font("Helvetica").fontSize(7).text(`Computer-generated receipt · printed ${day(now)} · balances as of printing`, left, footY, { width, lineBreak: false });
  doc.end();
  return done;
}
