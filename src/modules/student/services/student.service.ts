/**
 * Student Service. Pure business logic: receives schoolId, never `req`, so it can be reused
 * from scripts, jobs and tests.
 */
import { AppError } from "../../../utils/AppError.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import { pageMeta } from "../../../utils/pagination.js";
import { prisma, serializable, type Db } from "../../../lib/prisma.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import { confirmedUser } from "../../auth/services/accountSecurity.service.js";
import { enrollInTx } from "../../enrollment/services/enrollment.service.js";
import { createGuardianInTx, linkInTx } from "../../guardian/services/guardian.service.js";
import * as studentRepo from "../repositories/student.repository.js";
import { listEntries } from "../../timetable/services/timetable.service.js";
import { STUDENT } from "../../../config/roles.config.js";
import { hasPermission } from "../../../middleware/auth/authorize.js";
import { PLANS } from "../../../config/plans.config.js";
import type { EnrollmentStatus } from "../../../generated/prisma/client.js";
import type {
  CreateStudentInput,
  UpdateStudentInput,
  ListStudentsQuery,
  StudentStatusValue,
} from "../validators/student.validator.js";

export function mapUnique(error: unknown): never {
  if (isPrismaError(error, "P2002")) {
    const msg = String((error as Error).message);
    if (msg.includes("admissionNumber")) throw new AppError("CONFLICT", "Admission number is already in use.", 409);
    if (msg.includes("email")) throw new AppError("CONFLICT", "A student with this email already exists.", 409);
    if (msg.includes("rollNumber")) throw new AppError("CONFLICT", "That roll number is already taken in this section.", 409);
    throw new AppError("CONFLICT", "Student conflicts with an existing record.", 409);
  }
  throw error;
}

/** Leaving the school closes the active enrollment with the matching outcome. */
const ENROLLMENT_OUTCOME: Partial<Record<StudentStatusValue, EnrollmentStatus>> = {
  WITHDRAWN: "WITHDRAWN",
  TRANSFERRED: "TRANSFERRED",
  GRADUATED: "COMPLETED",
};

/**
 * The plan's cap on ACTIVE students; run inside a serializable transaction so two admissions can't
 * both take the last place. No subscription (or an unlimited plan) means no cap, as with modules.
 */
async function assertStudentCapacity(tx: Db, schoolId: string) {
  const sub = await tx.schoolSubscription.findUnique({ where: { schoolId }, select: { plan: true } });
  const limit = PLANS.find((p) => p.id === sub?.plan)?.studentLimit;
  if (limit == null) return;
  if ((await tx.student.count({ where: { schoolId, status: "ACTIVE" } })) >= limit) {
    throw new AppError("PLAN_LIMIT", `This school's plan allows ${limit} active students. Ask the platform team to upgrade the plan.`, 403);
  }
}

/** Student + optional enrollment + guardians inside the caller's (serializable) transaction; returns the id. */
export async function createStudentInTx(tx: Db, schoolId: string, data: CreateStudentInput): Promise<string> {
  const { enrollment, guardians, ...fields } = data;
  await assertStudentCapacity(tx, schoolId); // new students are always ACTIVE
  const student = await studentRepo.createStudent(tx, schoolId, fields);
  await recordAudit({ schoolId, action: "student.create", entityType: "Student", entityId: student.id, newValues: fields }, tx);
  if (enrollment) await enrollInTx(tx, schoolId, student.id, enrollment);
  for (const g of guardians ?? []) {
    const { relationship, isPrimary, isEmergencyContact, canPickUp } = g;
    const guardianId = "guardianId" in g ? g.guardianId : (await createGuardianInTx(tx, schoolId, g.guardian)).id;
    await linkInTx(tx, schoolId, student.id, guardianId, { relationship, isPrimary, isEmergencyContact, canPickUp });
  }
  return student.id;
}

export async function createStudent(schoolId: string, data: CreateStudentInput) {
  try {
    // Serializable: the section capacity check inside enrollInTx must not race.
    const id = await serializable((tx) => createStudentInTx(tx, schoolId, data));
    return getStudentById(schoolId, id);
  } catch (error) {
    mapUnique(error);
  }
}

class DryRunRollback extends Error {}

/**
 * Bulk admission (CSV import): every row goes through the same createStudentInTx as a single admission,
 * in one serializable transaction, so the file lands whole or not at all. A dry run does the real work
 * (duplicates, section capacity...) and rolls back, so the preview catches what the import would.
 * Stops at the first failing row: a failed statement aborts the Postgres transaction.
 */
export async function importStudents(schoolId: string, rows: CreateStudentInput[], dryRun: boolean) {
  let row = 0;
  try {
    await serializable(
      async (tx) => {
        for (row = 0; row < rows.length; row++) await createStudentInTx(tx, schoolId, rows[row]!);
        if (dryRun) throw new DryRunRollback();
      },
      5,
      120_000
    );
  } catch (error) {
    if (error instanceof DryRunRollback) return { dryRun, imported: 0, valid: rows.length };
    try {
      mapUnique(error);
    } catch (mapped) {
      if (!(mapped instanceof AppError)) throw mapped;
      throw new AppError(mapped.code, `Row ${row + 1}: ${mapped.message}`, mapped.statusCode);
    }
  }
  return { dryRun, imported: rows.length, valid: rows.length };
}

/**
 * Staff (anyone holding student.list) may view every student in the school. Everyone else, e.g.
 * guardians and students, only the students they are linked to. A guardian holding student.read
 * must never be able to page through other families' records.
 */
export async function getStudentForViewer(schoolId: string, userId: string, studentId: string) {
  await assertCanViewStudent(schoolId, userId, studentId);
  return getStudentById(schoolId, studentId);
}

/** The user is this student, or one of their guardians. */
export async function isLinkedToStudent(schoolId: string, userId: string, studentId: string) {
  const linked = await prisma.student.findFirst({
    where: { id: studentId, schoolId, OR: [{ userId }, { guardians: { some: { guardian: { userId } } } }] },
    select: { id: true },
  });
  return !!linked;
}

/** Staff (student.list) or linked self/guardian; 404 otherwise so ids can't be probed. */
export async function assertCanViewStudent(schoolId: string, userId: string, studentId: string) {
  const staff = await hasPermission(schoolId, userId, "student.list");
  if (!staff && !(await isLinkedToStudent(schoolId, userId, studentId))) {
    throw new AppError("NOT_FOUND", "Student not found", 404);
  }
}

/** The student's weekly timetable from their ACTIVE enrollment in the current academic year. */
export async function getStudentTimetable(schoolId: string, userId: string, studentId: string) {
  await assertCanViewStudent(schoolId, userId, studentId);
  const enrollment = await prisma.enrollment.findFirst({
    where: { schoolId, studentId, status: "ACTIVE", academicYear: { isCurrent: true } },
    select: { sectionId: true },
  });
  return enrollment ? listEntries(schoolId, { sectionId: enrollment.sectionId }) : [];
}

/** Give a student's registered account portal access: link it and grant the STUDENT role. */
export async function linkStudentUser(schoolId: string, studentId: string, email: string) {
  const { userId: previousUserId } = await getStudentById(schoolId, studentId);
  const user = await confirmedUser({ email });
  const role = await prisma.role.findUnique({ where: { schoolId_name: { schoolId, name: STUDENT } }, select: { id: true } });
  if (!role) throw new AppError("INTERNAL", "STUDENT role is missing for this school; run the seed.", 500);

  try {
    await prisma.$transaction(async (tx) => {
      await tx.student.update({ where: { id: studentId, schoolId }, data: { userId: user.id } });
      await tx.userRole.upsert({
        where: { userId_roleId: { userId: user.id, roleId: role.id } },
        update: {},
        create: { userId: user.id, roleId: role.id, schoolId },
      });
      // (schoolId, userId) is unique on Student, so the previous account is no longer a student here.
      if (previousUserId && previousUserId !== user.id) {
        await tx.userRole.deleteMany({ where: { userId: previousUserId, roleId: role.id } });
      }
      await recordAudit(
        { schoolId, action: "student.link_user", entityType: "Student", entityId: studentId, oldValues: { userId: previousUserId }, newValues: { userId: user.id } },
        tx
      );
    });
  } catch (error) {
    if (isPrismaError(error, "P2002")) {
      throw new AppError("CONFLICT", "That account is already linked to another student in this school.", 409);
    }
    throw error;
  }
  return getStudentById(schoolId, studentId);
}

/** The signed-in user's own student record in this school. */
export async function getMyStudent(schoolId: string, userId: string) {
  const student = await studentRepo.findStudentByUserId(schoolId, userId);
  if (!student) throw new AppError("NOT_FOUND", "No student record is linked to your account in this school.", 404);
  return student;
}

export async function getStudentById(schoolId: string, studentId: string) {
  const student = await studentRepo.findStudentById(schoolId, studentId);
  if (!student) throw new AppError("NOT_FOUND", "Student not found", 404);
  return student;
}

export async function listStudents(schoolId: string, q: ListStudentsQuery) {
  const { items, total } = await studentRepo.listStudents(schoolId, q);
  return { items, meta: pageMeta(total, q) };
}

export async function updateStudent(schoolId: string, studentId: string, data: UpdateStudentInput) {
  try {
    // Serializable: reactivating a student re-checks the plan's student cap, which must not race.
    await serializable(async (tx) => {
      const before = await tx.student.findFirst({ where: { id: studentId, schoolId } });
      if (!before) throw new AppError("NOT_FOUND", "Student not found", 404);
      if (data.status === "ACTIVE" && before.status !== "ACTIVE") await assertStudentCapacity(tx, schoolId);

      await studentRepo.updateStudent(tx, schoolId, studentId, data);

      const outcome = data.status && data.status !== before.status ? ENROLLMENT_OUTCOME[data.status] : undefined;
      if (outcome) {
        await tx.enrollment.updateMany({ where: { schoolId, studentId, status: "ACTIVE" }, data: { status: outcome } });
      }

      const changed = Object.keys(data) as (keyof UpdateStudentInput)[];
      await recordAudit(
        {
          schoolId,
          action: "student.update",
          entityType: "Student",
          entityId: studentId,
          oldValues: Object.fromEntries(changed.map((k) => [k, before[k]])),
          newValues: data,
        },
        tx
      );
    });
  } catch (error) {
    mapUnique(error);
  }
  return getStudentById(schoolId, studentId);
}
