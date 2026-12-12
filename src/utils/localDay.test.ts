import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { env } from "../config/env.js";
import { localDay } from "./localDay.js";

describe("localDay (SCHOOL_TZ default Asia/Kathmandu, UTC+5:45)", { skip: env.SCHOOL_TZ !== "Asia/Kathmandu" }, () => {
  it("puts 00:30 Nepal time on the Nepal date, not the previous UTC date", () => {
    assert.equal(localDay(new Date("2026-06-01T18:45:00Z")), "2026-06-02"); // 00:30 NPT on 2 June
  });
  it("keeps 23:59 Nepal time on the same Nepal date", () => {
    assert.equal(localDay(new Date("2026-06-02T18:14:00Z")), "2026-06-02"); // 23:59 NPT on 2 June
  });
  it("rolls the year at Nepal midnight on 1 January", () => {
    assert.equal(localDay(new Date("2026-12-31T18:15:00Z")), "2027-01-01");
  });
});
