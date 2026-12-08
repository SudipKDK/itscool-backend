import { z } from "zod";
import { paginationQuery } from "../../../utils/pagination.js";
import { id, optionalText } from "../../../utils/validators.js";

export const ENROLLMENT_STATUSES = ["ACTIVE", "PROMOTED", "REPEATED", "TRANSFERRED", "WITHDRAWN", "COMPLETED"] as const;

export const enrollmentBody = z.object({
  sectionId: id("section ID"),
  rollNumber: optionalText(20),
});

export const createEnrollmentSchema = z.object({
  body: enrollmentBody.extend({ studentId: id("student ID") }),
});

export const updateEnrollmentSchema = z.object({
  params: z.object({ id: id("enrollment ID") }),
  body: z
    .object({
      sectionId: id("section ID").optional(), // transfer within the same academic year
      rollNumber: optionalText(20),
      status: z.enum(ENROLLMENT_STATUSES).optional(),
    })
    .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Nothing to update" }),
});

export const listEnrollmentsSchema = z.object({
  query: paginationQuery.extend({
    sectionId: id("section ID").optional(),
    academicYearId: id("academic year ID").optional(),
    studentId: id("student ID").optional(),
    status: z.enum(ENROLLMENT_STATUSES).optional(),
  }),
});

export const promoteSchema = z.object({
  body: z
    .object({
      fromSectionId: id("section ID"),
      toSectionId: id("section ID"),
      // Omit to move every ACTIVE student of the source section.
      studentIds: z.array(id("student ID")).min(1).max(500).optional(),
      outcome: z.enum(["PROMOTED", "REPEATED"]).default("PROMOTED"),
    })
    .refine((b) => b.fromSectionId !== b.toSectionId, { message: "Source and target sections must differ" }),
});

export type EnrollmentInput = z.infer<typeof enrollmentBody>;
export type CreateEnrollmentInput = z.infer<typeof createEnrollmentSchema>["body"];
export type UpdateEnrollmentInput = z.infer<typeof updateEnrollmentSchema>["body"];
export type ListEnrollmentsQuery = z.infer<typeof listEnrollmentsSchema>["query"];
export type PromoteInput = z.infer<typeof promoteSchema>["body"];
