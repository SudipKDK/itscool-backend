import { AppError } from "../../../utils/AppError.js";
import { prisma, serializable } from "../../../lib/prisma.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import { createStudentInTx, mapUnique } from "../../student/services/student.service.js";
import { createStudentSchema } from "../../student/validators/student.validator.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import { pageArgs, pageMeta, type Pagination } from "../../../utils/pagination.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { STAGES, type CreateAdmissionInput, type EnrolInput, type UpdateAdmissionInput } from "../validators/admission.validator.js";

const include = { grade: { select: { id: true, name: true, level: true } }, student: { select: { id: true } } } satisfies Prisma.AdmissionInclude;
/** Writes match only rows not yet enrolled, so an enrolment committed after our read can't be overwritten. */
const notEnrolled = { stage: { not: "ENROLLED" }, studentId: null } satisfies Prisma.AdmissionWhereInput;
const enrolledConflict = (error: unknown, message: string): never => {
  if (isPrismaError(error, "P2025")) throw new AppError("CONFLICT", message, 409);
  throw error;
};

async function getRow(schoolId: string, id: string) {
  const a = await prisma.admission.findFirst({ where: { id, schoolId } });
  if (!a) throw new AppError("NOT_FOUND", "Admission not found.", 404);
  return a;
}

/** Year and grade must belong to this school (never trust ids from the client). */
async function assertRefs(schoolId: string, academicYearId?: string, gradeId?: string) {
  if (academicYearId && !(await prisma.academicYear.findFirst({ where: { id: academicYearId, schoolId }, select: { id: true } })))
    throw new AppError("NOT_FOUND", "Academic year not found.", 404);
  if (gradeId && !(await prisma.grade.findFirst({ where: { id: gradeId, schoolId }, select: { id: true } }))) throw new AppError("NOT_FOUND", "Class not found.", 404);
}

const toDate = (d: string | null | undefined) => (d === undefined ? undefined : d === null ? null : new Date(`${d}T00:00:00.000Z`));

type StageCounts = Record<(typeof STAGES)[number], number>;

/** One page of the year's admissions, plus a count per stage over ALL matches so board totals stay right. */
export async function listAdmissions(schoolId: string, q: Pagination & { academicYearId?: string; search?: string }) {
  const empty = Object.fromEntries(STAGES.map((s) => [s, 0])) as StageCounts;
  const academicYearId = q.academicYearId ?? (await prisma.academicYear.findFirst({ where: { schoolId, isCurrent: true }, select: { id: true } }))?.id;
  if (!academicYearId) return { items: [], meta: { ...pageMeta(0, q), stageCounts: empty } };
  const where: Prisma.AdmissionWhereInput = {
    schoolId,
    academicYearId,
    ...(q.search && {
      OR: ["firstName", "lastName", "guardianFirstName", "guardianLastName", "guardianPhone"].map((f) => ({ [f]: { contains: q.search, mode: "insensitive" as const } })),
    }),
  };
  const [items, groups] = await Promise.all([
    // id breaks ties so pages never repeat or skip rows.
    prisma.admission.findMany({ where, include, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], ...pageArgs(q) }),
    prisma.admission.groupBy({ by: ["stage"], where, _count: { _all: true } }),
  ]);
  const stageCounts = { ...empty };
  for (const g of groups) stageCounts[g.stage] = g._count._all;
  const total = Object.values(stageCounts).reduce((a, b) => a + b, 0);
  return { items, meta: { ...pageMeta(total, q), stageCounts } };
}

export async function createAdmission(schoolId: string, data: CreateAdmissionInput) {
  await assertRefs(schoolId, data.academicYearId, data.gradeId);
  return prisma.$transaction(async (tx) => {
    const a = await tx.admission.create({ data: { ...data, schoolId, dateOfBirth: toDate(data.dateOfBirth) }, include });
    await recordAudit({ schoolId, action: "admission.create", entityType: "Admission", entityId: a.id, newValues: { name: `${a.firstName} ${a.lastName}`, gradeId: a.gradeId } }, tx);
    return a;
  });
}

export async function updateAdmission(schoolId: string, id: string, data: UpdateAdmissionInput) {
  const before = await getRow(schoolId, id);
  if (before.stage === "ENROLLED") throw new AppError("CONFLICT", "This applicant is already enrolled; edit the student record instead.", 409);
  const phone = data.guardianPhone !== undefined ? data.guardianPhone : before.guardianPhone;
  const email = data.guardianEmail !== undefined ? data.guardianEmail : before.guardianEmail;
  if (!phone && !email) throw new AppError("BAD_REQUEST", "Add a phone number or email for the family", 400);
  await assertRefs(schoolId, data.academicYearId, data.gradeId);
  return prisma
    .$transaction(async (tx) => {
      const a = await tx.admission.update({
        where: { id, schoolId, AND: [notEnrolled] },
        // A reason only belongs on a declined application, whatever the request sends.
        data: { ...data, dateOfBirth: toDate(data.dateOfBirth), ...((data.stage ?? before.stage) !== "DECLINED" && { declineReason: null }) },
        include,
      });
      if (data.stage && data.stage !== before.stage) {
        await recordAudit({ schoolId, action: "admission.stage", entityType: "Admission", entityId: id, oldValues: { stage: before.stage }, newValues: { stage: data.stage, declineReason: data.declineReason ?? null } }, tx);
      }
      // Every other field that actually changed (names, contact details, class...), old and new.
      const changed = (Object.keys(data) as (keyof typeof data)[]).filter(
        (k) => k !== "stage" && k !== "declineReason" && JSON.stringify(before[k] ?? null) !== JSON.stringify(a[k] ?? null)
      );
      if (changed.length) {
        await recordAudit(
          {
            schoolId,
            action: "admission.update",
            entityType: "Admission",
            entityId: id,
            oldValues: Object.fromEntries(changed.map((k) => [k, before[k] ?? null])),
            newValues: Object.fromEntries(changed.map((k) => [k, a[k] ?? null])),
          },
          tx
        );
      }
      return a;
    })
    .catch((e: unknown) => enrolledConflict(e, "This applicant is already enrolled; edit the student record instead."));
}

export async function deleteAdmission(schoolId: string, id: string) {
  const a = await getRow(schoolId, id);
  if (a.stage === "ENROLLED") throw new AppError("CONFLICT", "Enrolled applicants are kept with their student record.", 409);
  await prisma
    .$transaction(async (tx) => {
      await tx.admission.delete({ where: { id, schoolId, AND: [notEnrolled] } });
      await recordAudit(
        {
          schoolId,
          action: "admission.delete",
          entityType: "Admission",
          entityId: id,
          oldValues: { name: `${a.firstName} ${a.lastName}`, gradeId: a.gradeId, stage: a.stage, guardian: `${a.guardianFirstName} ${a.guardianLastName}` },
        },
        tx
      );
    })
    .catch((e: unknown) => enrolledConflict(e, "Enrolled applicants are kept with their student record."));
}

/**
 * Turn the applicant into a student: student, enrollment and guardian are created and the admission
 * marked ENROLLED in ONE serializable transaction, so a double click can never create two students.
 */
export async function enrol(schoolId: string, id: string, data: EnrolInput) {
  try {
    const studentId = await serializable(async (tx) => {
      const a = await tx.admission.findFirst({ where: { id, schoolId } });
      if (!a) throw new AppError("NOT_FOUND", "Admission not found.", 404);
      if (a.stage === "ENROLLED" || a.studentId) throw new AppError("CONFLICT", "Already enrolled.", 409);
      if (a.stage === "DECLINED") throw new AppError("CONFLICT", "This application was declined. Reopen it first.", 409);
      const section = await tx.section.findFirst({ where: { id: data.sectionId, schoolId }, select: { gradeId: true, academicYearId: true } });
      if (!section) throw new AppError("NOT_FOUND", "Section not found.", 404);
      if (section.gradeId !== a.gradeId || section.academicYearId !== a.academicYearId)
        throw new AppError("BAD_REQUEST", "Pick a section of the class and year they applied for.", 400);
      // Parsed by the student API's own schema: same transforms and checks as admitting directly.
      const sid = await createStudentInTx(tx, schoolId, createStudentSchema.shape.body.parse({
        firstName: a.firstName,
        lastName: a.lastName,
        admissionNumber: data.admissionNumber ?? null,
        dateOfBirth: a.dateOfBirth ? a.dateOfBirth.toISOString().slice(0, 10) : null,
        gender: a.gender,
        enrollment: { sectionId: data.sectionId, rollNumber: data.rollNumber ?? null },
        guardians: [
          {
            relationship: a.guardianRelationship,
            isPrimary: true,
            isEmergencyContact: true,
            canPickUp: true,
            guardian: { firstName: a.guardianFirstName, lastName: a.guardianLastName, phone: a.guardianPhone, email: a.guardianEmail },
          },
        ],
      }));
      await tx.admission.update({ where: { id, schoolId }, data: { stage: "ENROLLED", studentId: sid, declineReason: null } });
      await recordAudit({ schoolId, action: "admission.enrol", entityType: "Admission", entityId: id, newValues: { studentId: sid, sectionId: data.sectionId } }, tx);
      return sid;
    });
    return await prisma.admission.findFirstOrThrow({ where: { id, schoolId, studentId }, include });
  } catch (error) {
    if (error instanceof AppError) throw error;
    mapUnique(error);
  }
}
