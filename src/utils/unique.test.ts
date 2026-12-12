import { test } from "node:test";
import assert from "node:assert/strict";
import { assertUniqueIgnoringCase, overlaps } from "./unique.js";

test("ranges overlap only when they share time; touching ends don't count", () => {
  assert.equal(overlaps({ start: "09:00", end: "09:45" }, { start: "09:10", end: "09:30" }), true);
  assert.equal(overlaps({ start: "09:00", end: "09:45" }, { start: "09:45", end: "10:30" }), false);
  assert.equal(overlaps({ start: new Date("2026-04-01"), end: new Date("2027-03-31") }, { start: new Date("2027-01-01"), end: new Date("2027-12-31") }), true);
});

test("a case-insensitive clash is a 409; no value or no clash passes", async () => {
  await assert.rejects(assertUniqueIgnoringCase(async () => ({ id: "x" }), "mathematics", "taken"), { statusCode: 409 });
  await assertUniqueIgnoringCase(async () => null, "Maths", "taken");
  await assertUniqueIgnoringCase(async () => ({ id: "x" }), null, "taken");
});
