import { z } from "zod";
import { paginationQuery } from "../../../utils/pagination.js";
import { id, name } from "../../../utils/validators.js";

const body = z
  .object({
    title: name(200),
    body: z.string().trim().min(1, "Cannot be empty").max(10_000),
    audience: z.enum(["SCHOOL", "GRADE", "SECTION"]),
    // Who reads it within that audience; none means everyone. Staff are TEACHER; admins always see it.
    roles: z.array(z.enum(["TEACHER", "STUDENT", "GUARDIAN"])).max(3).transform((r) => [...new Set(r)]).default([]),
    gradeId: id("grade ID").optional(),
    sectionId: id("section ID").optional(),
  })
  .refine(
    (b) =>
      (b.audience === "SCHOOL" && !b.gradeId && !b.sectionId) ||
      (b.audience === "GRADE" && !!b.gradeId && !b.sectionId) ||
      (b.audience === "SECTION" && !!b.sectionId && !b.gradeId),
    { error: "SCHOOL takes no target, GRADE needs gradeId, SECTION needs sectionId", path: ["audience"] }
  );

export const createAnnouncementSchema = z.object({ body });
export const updateAnnouncementSchema = z.object({
  params: z.object({ id: id("announcement ID") }),
  body: z.object({ title: name(200).optional(), body: z.string().trim().min(1).max(10_000).optional() }),
});
export const listAnnouncementsSchema = z.object({
  query: paginationQuery.extend({ unread: z.enum(["true", "false"]).transform((v) => v === "true").optional() }),
});

export type CreateAnnouncementInput = z.infer<typeof body>;
export type ListAnnouncementsQuery = z.infer<typeof listAnnouncementsSchema>["query"];
