import { z } from "zod";
import { id, isoDate, name, optionalText } from "../../../utils/validators.js";

const points = z.number().min(0, "Cannot be negative").max(10_000).refine((n) => Number.isInteger(n * 100), "At most two decimals");
const instructions = z.string().trim().min(1, "Cannot be empty").max(10_000);

export const createAssignmentSchema = z.object({
  body: z.object({
    classSubjectId: id("class subject ID"),
    // The same homework for other sections (one assignment each), e.g. every Class 8 section's Maths.
    alsoClassSubjectIds: z.array(id("class subject ID")).max(20).optional(),
    title: name(200),
    instructions,
    dueAt: isoDate.refine((d) => d.getTime() > Date.now(), "Due date must be in the future"),
    maxPoints: points.refine((n) => n > 0, "Must be more than 0").nullish(),
  }),
});

export const updateAssignmentSchema = z.object({
  params: z.object({ id: id("assignment ID") }),
  body: z.object({
    title: name(200).optional(),
    instructions: instructions.optional(),
    dueAt: isoDate.optional(),
    maxPoints: points.refine((n) => n > 0, "Must be more than 0").nullable().optional(),
  }),
});

export const listAssignmentsSchema = z.object({
  query: z.object({
    sectionId: id("section ID").optional(),
    classSubjectId: id("class subject ID").optional(),
    // "upcoming": due from now on; "past": already due. Omit for all.
    when: z.enum(["upcoming", "past"]).optional(),
  }),
});

export const gradeSchema = z.object({
  params: z.object({ id: id("assignment ID"), studentId: id("student ID") }),
  // onPaper: the student handed it in on paper; record it and grade it in one go.
  body: z.object({ points: points.nullable(), feedback: optionalText(5_000), onPaper: z.boolean().optional() }),
});

export const studentAssignmentParams = z.object({ params: z.object({ id: id("student ID"), assignmentId: id("assignment ID") }) });

export const submitSchema = z.object({
  params: z.object({ id: id("student ID"), assignmentId: id("assignment ID") }),
  body: z.object({
    body: z.string().trim().min(1, "Write something or explain what the link contains").max(20_000),
    // Links only (http/https): rendered as clickable for teachers, so no javascript: URLs.
    link: z.url({ protocol: /^https?$/, error: "Must be an http(s) link" }).max(2_000).nullish(),
  }),
});

export type CreateAssignmentInput = z.infer<typeof createAssignmentSchema>["body"];
export type UpdateAssignmentInput = z.infer<typeof updateAssignmentSchema>["body"];
export type ListAssignmentsQuery = z.infer<typeof listAssignmentsSchema>["query"];
export type GradeInput = z.infer<typeof gradeSchema>["body"];
export type SubmitInput = z.infer<typeof submitSchema>["body"];

export const returnSchema = z.object({
  params: z.object({ id: id("assignment ID"), studentId: id("student ID") }),
  body: z.object({ note: optionalText(2000) }),
});
