/**
 * Payment receipt PDF (A5). Rendered on demand: a payment row never changes, and refunds against
 * it are listed, so re-downloading always shows the receipt's current truth.
 */
import PDFDocument from "pdfkit";
import { formatNpr } from "./ledger.js";
import { useFonts } from "../../../utils/pdfFonts.js";
import { env } from "../../../config/env.js";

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
const format = (timeZone: string) => (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone });
/** Stored calendar dates (receivedAt) are UTC midnight; real timestamps (refunds, printing) read in the school's timezone. */
const day = format("UTC");
const stamp = format(env.SCHOOL_TZ);
const METHOD: Record<string, string> = { CASH: "Cash", BANK_TRANSFER: "Bank transfer", CHEQUE: "Cheque", CARD: "Card", OTHER: "Other" };

export function renderReceipt(d: ReceiptPdfData, now = new Date()): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A5", margin: 36, info: { Title: `Receipt ${d.receiptNumber}`, Author: d.school, Subject: "Payment receipt" } });
  useFonts(doc);
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const footY = doc.page.height - doc.page.margins.bottom - 14;
  // Start a new page rather than run into the footer, which is printed on the last page.
  const room = (h: number) => {
    if (doc.y + h > footY - 8) doc.addPage();
  };
  const rule = (y = doc.y) => doc.moveTo(left, y).lineTo(left + width, y).strokeColor(LINE).lineWidth(0.75).stroke();
  const pair = (label: string, value: string, bold = false) => {
    room(doc.font("regular").fontSize(9).heightOfString(label, { width: width * 0.4 }));
    const y = doc.y;
    doc.fillColor(MUTED).font("regular").fontSize(9).text(label, left, y, { width: width * 0.4 });
    const labelEnd = doc.y;
    doc.fillColor(INK).font(bold ? "bold" : "regular").fontSize(9).text(value, left + width * 0.4, y, { width: width * 0.6, align: "right" });
    doc.y = Math.max(doc.y, labelEnd) + 2; // the taller of the two cells, so a long label never overlaps the next row
  };

  doc.fillColor(ACCENT).font("bold").fontSize(15).text(d.school, left, 36, { width });
  doc.fillColor(INK).font("regular").fontSize(11).text("Payment receipt", { width });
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
  room(56);
  const boxY = doc.y;
  doc.rect(left, boxY, width, 44).fill("#f4f4f5");
  doc.fillColor(MUTED).font("regular").fontSize(8).text("AMOUNT RECEIVED", left + 12, boxY + 8, { width: width - 24 });
  doc.fillColor(INK).font("bold").fontSize(18).text(formatNpr(d.amount), left + 12, boxY + 18, { width: width - 24 });
  doc.y = boxY + 56;

  if (d.refunds.length) {
    room(30);
    doc.fillColor(MUTED).font("regular").fontSize(8).text("REFUNDED FROM THIS PAYMENT", left, doc.y, { width });
    doc.moveDown(0.3);
    for (const r of d.refunds) pair(`${stamp(r.refundedAt)} · ${r.reason}`, `-${formatNpr(r.amount)}`);
    doc.moveDown(0.3);
  }

  const rowH = doc.font("regular").fontSize(9).heightOfString("Rs") + 2;
  room(doc.currentLineHeight(true) * 0.6 + rowH * 3); // the rule and three balance rows stay together
  rule();
  doc.moveDown(0.6);
  pair("Invoice total", formatNpr(d.invoice.totalDue));
  pair("Paid to date", formatNpr(d.invoice.netPaid));
  pair("Balance remaining", formatNpr(d.invoice.balance), true);

  doc.fillColor(MUTED).font("regular").fontSize(7).text(`Computer-generated receipt · printed ${stamp(now)} · balances as of printing`, left, footY, { width, lineBreak: false });
  doc.end();
  return done;
}
