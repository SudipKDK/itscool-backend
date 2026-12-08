import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bandFor, percentOf, rank, subjectPassed, summarize, type Band } from "./grading.js";

const bands: Band[] = [
  { label: "C", minPercent: 40, remark: null },
  { label: "A", minPercent: 80, remark: "Excellent" },
  { label: "B", minPercent: 60, remark: null },
];

describe("grading", () => {
  it("computes percentages to two decimals and guards a zero maximum", () => {
    assert.equal(percentOf(2, 3), 66.67);
    assert.equal(percentOf(50, 50), 100);
    assert.equal(percentOf(0, 0), null);
  });

  it("picks the highest band reached, whatever order the bands are stored in", () => {
    assert.equal(bandFor(80, bands)?.label, "A"); // boundary is inclusive
    assert.equal(bandFor(79.99, bands)?.label, "B");
    assert.equal(bandFor(40, bands)?.label, "C");
    assert.equal(bandFor(39.5, bands), null);
    assert.equal(bandFor(null, bands), null);
    assert.equal(bandFor(90, []), null);
  });

  it("passes a subject at exactly the pass mark; absent fails; missing is unknown", () => {
    assert.equal(subjectPassed({ maxMarks: 100, passMarks: 40, marks: 40 }), true);
    assert.equal(subjectPassed({ maxMarks: 100, passMarks: 40, marks: 39.5 }), false);
    assert.equal(subjectPassed({ maxMarks: 100, passMarks: 40, marks: null }), false);
    assert.equal(subjectPassed({ maxMarks: 100, passMarks: 40, marks: undefined }), null);
  });

  it("summarizes totals; failing any subject fails overall; incomplete has no outcome", () => {
    assert.deepEqual(
      summarize([
        { maxMarks: 100, passMarks: 40, marks: 90 },
        { maxMarks: 50, passMarks: 20, marks: 30 },
      ]),
      { total: 120, max: 150, percent: 80, passed: true, complete: true }
    );
    assert.equal(summarize([{ maxMarks: 100, passMarks: 40, marks: 95 }, { maxMarks: 100, passMarks: 40, marks: null }]).passed, false);
    const partial = summarize([{ maxMarks: 100, passMarks: 40, marks: 95 }, { maxMarks: 100, passMarks: 40, marks: undefined }]);
    assert.equal(partial.complete, false);
    assert.equal(partial.percent, null);
    assert.equal(partial.passed, null);
    assert.equal(summarize([]).complete, false);
  });

  it("ranks with ties sharing a place and skips nulls", () => {
    assert.deepEqual(rank([80, 90, null, 90, 70]), [3, 1, null, 1, 4]);
    assert.deepEqual(rank([]), []);
  });
});
