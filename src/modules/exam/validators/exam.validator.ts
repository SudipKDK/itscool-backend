import { z } from "zod";
import { id, idParams, name, optionalText } from "../../../utils/validators.js";

/** Marks: non-negative, at most two decimals (half and quarter marks are common). */
const score = z.number().min(0, "Cannot be negative").max(10_000).refine((n) => Number.isInteger(n * 100), "At most two decimals");

export const gradingScaleSchema = z.object({
  body: z.object({
    bands: z
      .array(z.object({ label: name(10), minPercent: z.number().min(0).max(100), remark: optionalText(100) }))
      .max(20)
      .refine((b) => new Set(b.map((x) => x.label.toLowerCase())).size === b.length, "Band labels must be unique")
      .refine((b) => new Set(b.map((x) => x.minPercent)).size === b.length, "Band minimums must be unique")
      // Otherwise low marks get no grade at all on results and report cards.
      .refine((b) => b.length === 0 || b.some((x) => x.minPercent === 0), "Add a band that starts at 0% (for example NG) so every mark gets a grade"),
  }),
});

export const createExamSchema = z.object({
  body: z.object({ academicYearId: id("academic year ID"), termId: id("term ID").nullish(), name: name(100) }),
});

export const updateExamSchema = z.object({
  params: z.object({ id: id("exam ID") }),
  body: z.object({ name: name(100).optional(), termId: id("term ID").nullable().optional() }),
});

export const listExamsSchema = z.object({ query: z.object({ academicYearId: id("academic year ID").optional() }) });

const marksRule = (b: { maxMarks?: number; passMarks?: number }) => b.maxMarks === undefined || b.passMarks === undefined || b.passMarks <= b.maxMarks;
const marksMessage = { message: "Pass marks cannot exceed max marks", path: ["passMarks"] };

export const addExamSubjectsSchema = z.object({
  params: z.object({ id: id("exam ID") }),
  body: z
    .object({
      // Either specific class subjects, or every subject of the given sections.
      classSubjectIds: z.array(id("class subject ID")).max(500).optional(),
      sectionIds: z.array(id("section ID")).max(100).optional(),
      maxMarks: score.refine((n) => n > 0, "Must be more than 0"),
      passMarks: score,
    })
    .refine((b) => b.classSubjectIds?.length || b.sectionIds?.length, { message: "Choose class subjects or sections", path: ["sectionIds"] })
    .refine(marksRule, marksMessage),
});

const examSubjectParams = z.object({ id: id("exam ID"), subjectId: id("exam subject ID") });

export const updateExamSubjectSchema = z.object({
  params: examSubjectParams,
  body: z
    .object({ maxMarks: score.refine((n) => n > 0, "Must be more than 0").optional(), passMarks: score.optional() })
    .refine(marksRule, marksMessage),
});

export const examSubjectSchema = z.object({ params: examSubjectParams });

export const saveMarksSchema = z.object({
  params: examSubjectParams,
  body: z.object({
    marks: z
      .array(z.object({ studentId: id("student ID"), marks: score.nullable(), remark: optionalText(200) }))
      .min(1)
      .max(500)
      .refine((m) => new Set(m.map((x) => x.studentId)).size === m.length, "Each student may appear once"),
  }),
});

export const resultsSchema = z.object({
  params: z.object({ id: id("exam ID") }),
  query: z.object({ sectionId: id("section ID") }),
});

/** Conduct on the report card, best first. */
export const CONDUCT_GRADES = ["Excellent", "Very good", "Good", "Satisfactory", "Needs improvement"] as const;

export const remarksSchema = z.object({
  params: z.object({ id: id("exam ID") }),
  query: z.object({ sectionId: id("section ID") }),
});
export const saveRemarksSchema = z.object({
  params: z.object({ id: id("exam ID") }),
  body: z.object({
    sectionId: id("section ID"),
    remarks: z
      .array(z.object({ studentId: id("student ID"), remark: optionalText(500), conduct: z.enum(CONDUCT_GRADES).nullish() }))
      .min(1)
      .max(500)
      .refine((m) => new Set(m.map((x) => x.studentId)).size === m.length, "Each student may appear once"),
  }),
});

export { idParams };

export type GradingScaleInput = z.infer<typeof gradingScaleSchema>["body"];
export type CreateExamInput = z.infer<typeof createExamSchema>["body"];
export type UpdateExamInput = z.infer<typeof updateExamSchema>["body"];
export type AddExamSubjectsInput = z.infer<typeof addExamSubjectsSchema>["body"];
export type UpdateExamSubjectInput = z.infer<typeof updateExamSubjectSchema>["body"];
export type SaveMarksInput = z.infer<typeof saveMarksSchema>["body"];
export type SaveRemarksInput = z.infer<typeof saveRemarksSchema>["body"];
