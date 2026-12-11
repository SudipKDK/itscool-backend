import { z } from "zod";
import { paginationQuery } from "../../../utils/pagination.js";
import { id, isoDate, optionalText } from "../../../utils/validators.js";

/** What a teacher may change about themselves. */
const personal = {
  firstName: optionalText(100),
  lastName: optionalText(100),
  phone: z.string().trim().regex(/^\+?[\d\s()-]{6,20}$/, "Invalid phone number").nullish(), // same rule as guardians
  qualifications: optionalText(500),
};

const profile = {
  employeeId: optionalText(50),
  designation: optionalText(100),
  joinedAt: isoDate.optional(),
  ...personal,
};

export const updateMeSchema = z.object({ body: z.object(personal) });

export const createTeacherSchema = z.object({
  body: z
    .object({
      userId: id("user ID").optional(),
      email: z.string().trim().toLowerCase().pipe(z.email()).optional(),
      ...profile,
    })
    .refine((b) => !!b.userId !== !!b.email, { message: "Provide exactly one of userId or email", path: ["email"] }),
});

export const updateTeacherSchema = z.object({
  params: z.object({ id: id("teacher ID") }),
  body: z.object({ ...profile, isActive: z.boolean().optional() }),
});

export const listTeachersSchema = z.object({
  query: paginationQuery.extend({
    search: z.string().trim().max(100).optional(),
    isActive: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  }),
});

export type CreateTeacherInput = z.infer<typeof createTeacherSchema>["body"];
export type UpdateTeacherInput = z.infer<typeof updateTeacherSchema>["body"];
export type ListTeachersQuery = z.infer<typeof listTeachersSchema>["query"];
export type UpdateMeInput = z.infer<typeof updateMeSchema>["body"];
