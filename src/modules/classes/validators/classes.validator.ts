import { z } from "zod";
import { id, name, time } from "../../../utils/validators.js";

const capacity = z.number().int().positive("Capacity must be positive").max(1000);

// ─── Grades (class levels) ───────────────────────────────────────────────────

const gradeBody = z.object({ name: name(50), level: z.number().int().min(0).max(100) });

export const createGradeSchema = z.object({ body: gradeBody });
export const updateGradeSchema = z.object({ params: z.object({ id: id("grade ID") }), body: gradeBody.partial() });

// ─── Rooms ───────────────────────────────────────────────────────────────────

const roomBody = z.object({ name: name(50), capacity: capacity.nullish() });

export const createRoomSchema = z.object({ body: roomBody });
export const updateRoomSchema = z.object({ params: z.object({ id: id("room ID") }), body: roomBody.partial() });

// ─── Periods (school-defined time slots) ─────────────────────────────────────

const periodBody = z.object({
  name: name(50),
  startTime: time,
  endTime: time,
  sortOrder: z.number().int().min(0).max(100),
  isBreak: z.boolean().optional().default(false),
});
const timesInOrder = (b: { startTime?: string; endTime?: string }) =>
  !b.startTime || !b.endTime || b.startTime < b.endTime;
const timeOrder = () => ({ error: "Start time must be before end time.", path: ["endTime"] });

export const createPeriodSchema = z.object({ body: periodBody.refine(timesInOrder, timeOrder()) });
export const updatePeriodSchema = z.object({
  params: z.object({ id: id("period ID") }),
  body: periodBody.partial().extend({ isBreak: z.boolean().optional() }).refine(timesInOrder, timeOrder()),
});

// ─── Sections ────────────────────────────────────────────────────────────────

const sectionBody = z.object({
  gradeId: id("grade ID"),
  academicYearId: id("academic year ID"),
  name: name(20), // e.g. "A"
  capacity: capacity.nullish(),
  classTeacherId: id("teacher ID").nullish(),
  roomId: id("room ID").nullish(),
});

export const createSectionSchema = z.object({ body: sectionBody });
export const updateSectionSchema = z.object({
  params: z.object({ id: id("section ID") }),
  // Moving a section to another grade/year would orphan its enrollments' meaning, so it is not editable.
  body: sectionBody.omit({ gradeId: true, academicYearId: true }).partial(),
});
export const listSectionsSchema = z.object({
  query: z.object({
    academicYearId: id("academic year ID").optional(),
    gradeId: id("grade ID").optional(),
  }),
});

// ─── Class subjects (section + subject + teacher) ────────────────────────────

export const addClassSubjectSchema = z.object({
  params: z.object({ id: id("section ID") }),
  body: z.object({ subjectId: id("subject ID"), teacherId: id("teacher ID").nullish() }),
});
export const updateClassSubjectSchema = z.object({
  params: z.object({ id: id("section ID"), classSubjectId: id("class subject ID") }),
  body: z.object({ teacherId: id("teacher ID").nullable() }),
});
export const classSubjectParamsSchema = z.object({
  params: z.object({ id: id("section ID"), classSubjectId: id("class subject ID") }),
});

export type CreateGradeInput = z.infer<typeof createGradeSchema>["body"];
export type UpdateGradeInput = z.infer<typeof updateGradeSchema>["body"];
export type CreateRoomInput = z.infer<typeof createRoomSchema>["body"];
export type UpdateRoomInput = z.infer<typeof updateRoomSchema>["body"];
export type CreatePeriodInput = z.infer<typeof createPeriodSchema>["body"];
export type UpdatePeriodInput = z.infer<typeof updatePeriodSchema>["body"];
export type CreateSectionInput = z.infer<typeof createSectionSchema>["body"];
export type UpdateSectionInput = z.infer<typeof updateSectionSchema>["body"];
export type ListSectionsQuery = z.infer<typeof listSectionsSchema>["query"];
export type AddClassSubjectInput = z.infer<typeof addClassSubjectSchema>["body"];
