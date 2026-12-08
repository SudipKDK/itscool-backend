import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { csvRow } from "./csv.js";
import { attendanceRate, countBy } from "../modules/attendance/services/rate.js";

describe("csvRow", () => {
  it("quotes only when needed and doubles quotes", () => {
    assert.equal(csvRow(["plain", 'say "hi"', "a,b", "two\nlines", null, undefined]), 'plain,"say ""hi""","a,b","two\nlines",,\r\n');
  });

  it("neutralises formulas but keeps real numbers numeric", () => {
    assert.equal(csvRow(['=HYPERLINK("http://x")', "+1+cmd", "@SUM(A1)", "-2+3"]), `"'=HYPERLINK(""http://x"")",'+1+cmd,'@SUM(A1),'-2+3\r\n`);
    assert.equal(csvRow(["-500", "+977", -1.5, 0]), "-500,+977,-1.5,0\r\n");
  });

  it("formats dates, booleans and non-finite numbers", () => {
    assert.equal(csvRow([new Date("2026-01-02T03:04:05.000Z"), true, Number.NaN]), "2026-01-02T03:04:05.000Z,true,\r\n");
  });
});

describe("attendanceRate", () => {
  it("counts late and half-day as attended and leaves excused out", () => {
    assert.equal(attendanceRate({ PRESENT: 6, LATE: 1, HALF_DAY: 1, ABSENT: 2, EXCUSED: 5 }), 80);
    assert.equal(attendanceRate({ EXCUSED: 3 }), null);
    assert.equal(attendanceRate({}), null);
    assert.equal(attendanceRate({ PRESENT: 2, ABSENT: 1 }), 66.7);
    assert.deepEqual(countBy(["PRESENT", "ABSENT", "PRESENT"]), { PRESENT: 2, ABSENT: 1 });
  });
});
