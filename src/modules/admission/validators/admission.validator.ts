import { z } from "zod";
import { id, name, optionalText, admissionNumber, birthDay } from "../../../utils/validators.js";
import { paginationQuery } from "../../../utils/pagination.js";

export const STAGES = ["ENQUIRY", "APPLIED", "OFFERED", "ENROLLED", "DECLINED"] as const;
const email = z.string().trim().toLowerCase().pipe(z.email("Must be a valid email").max(254));
const phone = z.string().trim().regex(/^\+?[\d\s-]{7,20}$/, "Enter a phone number like +977 98XXXXXXXX");

const fields = z.object({
  academicYearId: id("academic year ID"),
  gradeId: id("grade ID"),
  firstName: name(100),
  lastName: name(100),
  dateOfBirth: birthDay.nullish(),
  gender: z.enum(["MALE", "FEMALE", "OTHER"]).nullish(),
  guardianFirstName: name(100),
  guardianLastName: name(100),
  guardianRelationship: name(50).optional(),
  guardianPhone: phone.nullish(),
  guardianEmail: email.nullish(),
  source: optionalText(50),
  notes: optionalText(2000),
});

const reachable = (b: { guardianPhone?: string | null; guardianEmail?: string | null }) => !!(b.guardianPhone || b.guardianEmail);

export const createAdmissionSchema = z.object({
  body: fields.refine(reachable, { path: ["guardianPhone"], message: "Add a phone number or email for the family" }),
});

export const updateAdmissionSchema = z.object({
  params: z.object({ id: id("admission ID") }),
  // ENROLLED is reached only through /enrol, which creates the student.
  body: fields
    .partial()
    .extend({ stage: z.enum(["ENQUIRY", "APPLIED", "OFFERED", "DECLINED"]).optional(), declineReason: optionalText(300) })
    .refine((b) => Object.keys(b).length > 0, "Nothing to update"),
});

export const enrolSchema = z.object({
  params: z.object({ id: id("admission ID") }),
  body: z.object({ sectionId: id("section ID"), rollNumber: optionalText(20), admissionNumber: admissionNumber }),
});

export const listAdmissionsSchema = z.object({
  query: paginationQuery.extend({ academicYearId: id("academic year ID").optional(), search: z.string().trim().max(100).optional() }),
});

export type CreateAdmissionInput = z.infer<typeof createAdmissionSchema>["body"];
export type UpdateAdmissionInput = z.infer<typeof updateAdmissionSchema>["body"];
export type EnrolInput = z.infer<typeof enrolSchema>["body"];
