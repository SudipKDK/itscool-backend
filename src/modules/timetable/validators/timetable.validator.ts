import { z } from "zod";
import { DAYS, id, time } from "../../../utils/validators.js";

const slot = {
  // Saturday is the weekly holiday in Nepal; the week views and teacher dashboard assume no lessons then.
  dayOfWeek: z.enum(DAYS).refine((d) => d !== "SATURDAY", "Saturday is the weekly holiday; pick another day"),
  periodId: id("period ID").optional(), // either a school period...
  startTime: time.optional(), // ...or explicit times
  endTime: time.optional(),
  roomId: id("room ID").nullish(),
};

const slotRule = (b: { periodId?: string; startTime?: string; endTime?: string }) =>
  b.periodId ? !b.startTime && !b.endTime : !!b.startTime && !!b.endTime && b.startTime < b.endTime;
const slotMessage = () => ({ error: "Provide either periodId, or startTime < endTime (HH:mm)", path: ["startTime"] });

export const createEntrySchema = z.object({
  body: z.object({ classSubjectId: id("class subject ID"), ...slot }).refine(slotRule, slotMessage()),
});

export const updateEntrySchema = z.object({
  params: z.object({ id: id("timetable entry ID") }),
  body: z.object(slot).refine(slotRule, slotMessage()),
});

export const listEntriesSchema = z.object({
  query: z
    .object({
      sectionId: id("section ID").optional(),
      teacherId: id("teacher ID").optional(),
      roomId: id("room ID").optional(),
      dayOfWeek: z.enum(DAYS).optional(),
    })
    .refine((q) => q.sectionId || q.teacherId || q.roomId, { message: "Filter by sectionId, teacherId or roomId" }),
});

export const cloneSchema = z.object({
  body: z
    .object({
      fromSectionId: id("section ID"),
      toSectionId: id("section ID"),
      // Without it, a target that already has lessons is refused rather than silently merged.
      replace: z.boolean().default(false),
    })
    .refine((b) => b.fromSectionId !== b.toSectionId, { message: "Source and target sections must differ", path: ["toSectionId"] }),
});

export const myTimetableSchema = z.object({ query: z.object({ dayOfWeek: z.enum(DAYS).optional() }) });

export type CreateEntryInput = z.infer<typeof createEntrySchema>["body"];
export type UpdateEntryInput = z.infer<typeof updateEntrySchema>["body"];
export type CloneInput = z.infer<typeof cloneSchema>["body"];
export type ListEntriesQuery = z.infer<typeof listEntriesSchema>["query"];
export type DayOfWeekValue = (typeof DAYS)[number];
