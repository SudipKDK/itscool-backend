import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderReceipt } from "./receipt.pdf.js";

describe("receipt pdf", () => {
  it("embeds Mukta (Latin + Devanagari) instead of Latin-only Helvetica", async () => {
    const pdf = await renderReceipt({
      school: "श्री जनता माध्यमिक विद्यालय",
      receiptNumber: "RCT-2026-0001",
      receivedAt: new Date("2026-06-01T00:00:00Z"),
      amount: 150_000,
      method: "CASH",
      reference: null,
      note: null,
      student: { name: "सीता क्षेत्री", admissionNumber: "A-12", className: "Grade 5 A" },
      invoice: { number: "INV-2026-0001", title: "Term 1 fees", totalDue: 150_000, netPaid: 150_000, balance: 0 },
      refunds: [],
    });
    const text = pdf.toString("latin1");
    assert.match(text, /\/BaseFont \/\w+\+Mukta-Regular/);
    assert.match(text, /\/BaseFont \/\w+\+Mukta-Bold/);
    assert.doesNotMatch(text, /Helvetica/);
  });
});
