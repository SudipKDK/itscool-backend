import { z } from "zod";
import { paginationQuery } from "../../../utils/pagination.js";
import { id, isoDate, name, optionalText, admissionNumber, birthDate } from "../../../utils/validators.js";
import { enrollmentBody } from "../../enrollment/validators/enrollment.validator.js";
import { guardianBody, linkFlags } from "../../guardian/validators/guardian.validator.js";

export const STUDENT_STATUSES = ["ACTIVE", "INACTIVE", "GRADUATED", "TRANSFERRED", "WITHDRAWN"] as const;

const studentFields = z.object({
  firstName: name(100),
  lastName: name(100),
  email: z.string().trim().toLowerCase().pipe(z.email("Must be a valid email")).nullish(),
  admissionNumber: admissionNumber,
  gender: z.enum(["MALE", "FEMALE", "OTHER"]).nullish(),
  dateOfBirth: birthDate.nullish(),
});

// Either link an existing guardian or create one inline during admission.
const admissionGuardian = linkFlags.and(
  z.union([z.object({ guardianId: id("guardian ID") }), z.object({ guardian: guardianBody })])
);

export const createStudentSchema = z.object({
  body: studentFields.extend({
    enrollment: enrollmentBody.optional(),
    guardians: z
      .array(admissionGuardian)
      .max(5)
      .optional()
      .refine((gs) => !gs || gs.filter((g) => g.isPrimary).length <= 1, "At most one primary guardian"),
  }),
});

/** CSV import: the same body as one admission, per row. dryRun (default) checks without saving. */
export const importStudentsSchema = z.object({
  body: z.object({
    dryRun: z.boolean().default(true),
    rows: z.array(createStudentSchema.shape.body).min(1, "The file has no students").max(1000, "Import at most 1,000 students at a time"),
  }),
});

export const updateStudentSchema = z.object({
  params: z.object({ id: id("student ID") }),
  body: studentFields.partial().extend({ status: z.enum(STUDENT_STATUSES).optional() }),
});

export const listStudentsSchema = z.object({
  query: paginationQuery.extend({
    search: z.string().trim().max(100).optional(),
    status: z.enum(STUDENT_STATUSES).optional(),
    sectionId: id("section ID").optional(),
    gradeId: id("grade ID").optional(),
    academicYearId: id("academic year ID").optional(),
    sort: z.enum(["name", "admissionNumber", "createdAt"]).default("name"),
    order: z.enum(["asc", "desc"]).default("asc"),
  }),
});

export const studentGuardianParams = z.object({
  id: id("student ID"),
  guardianId: id("guardian ID"),
});

export const linkGuardianSchema = z.object({
  params: z.object({ id: id("student ID") }),
  body: linkFlags.extend({ guardianId: id("guardian ID") }),
});

export const unlinkGuardianSchema = z.object({ params: studentGuardianParams });

export type CreateStudentInput = z.infer<typeof createStudentSchema>["body"];
export type UpdateStudentInput = z.infer<typeof updateStudentSchema>["body"];
export type ListStudentsQuery = z.infer<typeof listStudentsSchema>["query"];
export type StudentStatusValue = (typeof STUDENT_STATUSES)[number];

export const linkStudentUserSchema = z.object({
  params: z.object({ id: id("student ID") }),
  body: z.object({ email: z.string().trim().toLowerCase().pipe(z.email("Must be a valid email")) }),
});

export const reportCardPdfSchema = z.object({ params: z.object({ id: id("student ID"), examId: id("exam ID") }) });
