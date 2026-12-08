import { z } from "zod";
import { id, isoDate, name, optionalText } from "../../../utils/validators.js";

// ─── Academic Years ──────────────────────────────────────────────────────────

const yearBody = z.object({
  name: name(50),
  startDate: isoDate,
  endDate: isoDate,
  isCurrent: z.boolean().optional().default(false),
});

const datesInOrder = (b: { startDate?: Date; endDate?: Date }) =>
  !b.startDate || !b.endDate || b.startDate < b.endDate;
// Factory: zod mutates refine params, so each schema needs its own object.
const dateOrder = (error = "Start date must be before end date.") => ({ error, path: ["endDate"] });

export const createAcademicYearSchema = z.object({ body: yearBody.refine(datesInOrder, dateOrder()) });

export const updateAcademicYearSchema = z.object({
  params: z.object({ id: id("academic year ID") }),
  body: yearBody
    .partial()
    .extend({ isCurrent: z.boolean().optional() })
    .refine(datesInOrder, dateOrder()),
});

export const academicYearIdParamSchema = z.object({ params: z.object({ id: id("academic year ID") }) });

// ─── Terms ───────────────────────────────────────────────────────────────────

const termBody = z.object({ name: name(50), startDate: isoDate, endDate: isoDate });

export const createTermSchema = z.object({
  params: z.object({ yearId: id("academic year ID") }),
  body: termBody.refine(datesInOrder, dateOrder("Term start date must be before end date.")),
});

export const yearIdParamSchema = z.object({ params: z.object({ yearId: id("academic year ID") }) });

export const updateTermSchema = z.object({
  params: z.object({ yearId: id("academic year ID"), termId: id("term ID") }),
  body: termBody.partial().refine(datesInOrder, dateOrder("Term start date must be before end date.")),
});

export const termIdParamSchema = z.object({
  params: z.object({ yearId: id("academic year ID"), termId: id("term ID") }),
});

// ─── Subjects ─────────────────────────────────────────────────────────────────

const subjectBody = z.object({
  name: name(100),
  code: optionalText(20).transform((v) => v?.toUpperCase() ?? v), // "" or null clears it
});

export const createSubjectSchema = z.object({ body: subjectBody });

export const updateSubjectSchema = z.object({
  params: z.object({ id: id("subject ID") }),
  body: subjectBody.partial(),
});

export const subjectIdParamSchema = z.object({ params: z.object({ id: id("subject ID") }) });

// ─── Inferred Types ───────────────────────────────────────────────────────────

export type CreateAcademicYearInput = z.infer<typeof createAcademicYearSchema>["body"];
export type UpdateAcademicYearInput = z.infer<typeof updateAcademicYearSchema>["body"];
export type CreateTermInput = z.infer<typeof createTermSchema>["body"];
export type UpdateTermInput = z.infer<typeof updateTermSchema>["body"];
export type CreateSubjectInput = z.infer<typeof createSubjectSchema>["body"];
export type UpdateSubjectInput = z.infer<typeof updateSubjectSchema>["body"];
