import { z } from "zod";
import { id, optionalText } from "../../../utils/validators.js";

export const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "LATE", "EXCUSED", "HALF_DAY"] as const;
const day = z.iso.date({ error: "Date must be YYYY-MM-DD" });

const registerParams = z.object({ sectionId: id("section ID"), date: day });

export const getRegisterSchema = z.object({ params: registerParams });

export const markRegisterSchema = z.object({
  params: registerParams,
  body: z.object({
    records: z
      .array(z.object({ studentId: id("student ID"), status: z.enum(ATTENDANCE_STATUSES), remark: optionalText(200) }))
      .max(500)
      .refine((rs) => new Set(rs.map((r) => r.studentId)).size === rs.length, "Each student may appear only once"),
    submit: z.boolean().optional().default(false),
  }),
});

export const correctRecordSchema = z.object({
  params: registerParams.extend({ studentId: id("student ID") }),
  body: z.object({
    status: z.enum(ATTENDANCE_STATUSES),
    remark: optionalText(200),
    reason: z.string().trim().min(3, "A reason is required for corrections").max(500),
  }),
});

const range = z
  .object({ from: day, to: day })
  .refine((q) => q.from <= q.to, { error: "from must be on or before to", path: ["to"] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= 366, { error: "Range is limited to one year", path: ["to"] });

export const dayQuerySchema = z.object({ query: z.object({ date: day }) });
export const sectionReportSchema = z.object({ params: z.object({ sectionId: id("section ID") }), query: range });
export const studentReportSchema = z.object({ params: z.object({ studentId: id("student ID") }), query: range });

export type MarkRegisterInput = z.infer<typeof markRegisterSchema>["body"];
export type CorrectRecordInput = z.infer<typeof correctRecordSchema>["body"];
export type AttendanceStatusValue = (typeof ATTENDANCE_STATUSES)[number];

// ─── Absence requests ────────────────────────────────────────────────────────

export const createAbsenceSchema = z.object({
  body: z
    .object({ studentId: id("student ID"), fromDate: day, toDate: day, reason: z.string().trim().min(3, "Say why").max(500) })
    .refine((b) => b.fromDate <= b.toDate, { error: "The last day can't be before the first", path: ["toDate"] }),
});
export const listAbsenceSchema = z.object({ query: z.object({ status: z.enum(["PENDING", "APPROVED", "DECLINED"]).optional() }) });
export const decideAbsenceSchema = z.object({
  params: z.object({ id: id("request ID") }),
  body: z.object({ approve: z.boolean(), note: optionalText(500) }),
});
