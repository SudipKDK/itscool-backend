import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { balanceOf, formatNpr, netPaid, signedAdjustment, statusOf, totalDue } from "./ledger.js";

const due = new Date("2026-06-30T00:00:00Z");
const before = new Date("2026-06-01T00:00:00Z");
const after = new Date("2026-07-15T00:00:00Z");
const open = { voidedAt: null, dueDate: due };

describe("ledger", () => {
  it("computes balance from charges, adjustments, payments and refunds", () => {
    const t = { charges: 1_500_000, adjustments: -150_000, paid: 1_000_000, refunded: 200_000 };
    assert.equal(totalDue(t), 1_350_000);
    assert.equal(netPaid(t), 800_000);
    assert.equal(balanceOf(t), 550_000);
  });

  it("derives status: void wins, then paid, then overdue, then partial/unpaid", () => {
    assert.equal(statusOf({ charges: 100, adjustments: 0, paid: 0, refunded: 0 }, { voidedAt: before, dueDate: due }, after), "VOID");
    assert.equal(statusOf({ charges: 100, adjustments: 0, paid: 100, refunded: 0 }, open, after), "PAID");
    assert.equal(statusOf({ charges: 100, adjustments: -100, paid: 0, refunded: 0 }, open, after), "PAID"); // fully waived
    assert.equal(statusOf({ charges: 100, adjustments: 0, paid: 40, refunded: 0 }, open, after), "OVERDUE");
    assert.equal(statusOf({ charges: 100, adjustments: 0, paid: 40, refunded: 0 }, open, before), "PARTIAL");
    assert.equal(statusOf({ charges: 100, adjustments: 0, paid: 40, refunded: 40 }, open, before), "UNPAID"); // refunded in full
  });

  it("signs adjustments by kind, ignoring the sign the caller sent except for corrections", () => {
    assert.equal(signedAdjustment("DISCOUNT", 500), -500);
    assert.equal(signedAdjustment("SCHOLARSHIP", -500), -500);
    assert.equal(signedAdjustment("WAIVER", 500), -500);
    assert.equal(signedAdjustment("LATE_FEE", -500), 500);
    assert.equal(signedAdjustment("CORRECTION", -500), -500);
    assert.equal(signedAdjustment("CORRECTION", 500), 500);
  });

  it("formats NPR with lakh grouping", () => {
    assert.equal(formatNpr(15_000_000), "Rs 1,50,000.00");
    assert.equal(formatNpr(5), "Rs 0.05");
    assert.equal(formatNpr(-50_000), "-Rs 500.00");
  });
});
