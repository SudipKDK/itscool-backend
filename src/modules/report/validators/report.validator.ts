import { z } from "zod";
import { id } from "../../../utils/validators.js";

const day = z.iso.date("Use YYYY-MM-DD");
const MAX_RANGE_DAYS = 400; // a school year plus margin; keeps every scan bounded

const range = z
  .object({ from: day, to: day })
  .refine((q) => q.from <= q.to, { message: "'from' must be on or before 'to'", path: ["from"] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= MAX_RANGE_DAYS, { message: `At most ${MAX_RANGE_DAYS} days`, path: ["to"] });

export const overviewSchema = z.object({ query: z.object({ academicYearId: id("academic year ID").optional() }) });
export const trendSchema = z.object({ query: range.and(z.object({ sectionId: id("section ID").optional() })) });
export const rangeSchema = z.object({ query: range });
export const atRiskSchema = z.object({
  query: range.and(
    z.object({
      sectionId: id("section ID").optional(),
      threshold: z.coerce.number().min(1).max(100).default(75),
      minDays: z.coerce.number().int().min(1).max(365).default(5),
    })
  ),
});
export const examParams = z.object({ params: z.object({ examId: id("exam ID") }) });
export const yearSchema = z.object({ query: z.object({ academicYearId: id("academic year ID") }) });

export const exportStudentsSchema = z.object({ query: z.object({ academicYearId: id("academic year ID").optional() }) });
export const exportAttendanceSchema = trendSchema;
export const exportExamSchema = z.object({ query: z.object({ examId: id("exam ID") }) });
export const exportInvoicesSchema = yearSchema;
export const exportPaymentsSchema = rangeSchema;
