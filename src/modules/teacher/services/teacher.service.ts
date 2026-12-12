import { AppError } from "../../../utils/AppError.js";
import { prisma } from "../../../lib/prisma.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import { pageMeta } from "../../../utils/pagination.js";
import { TEACHER } from "../../../config/roles.config.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import { confirmedUser } from "../../auth/services/accountSecurity.service.js";
import * as teacherRepo from "../repositories/teacher.repository.js";
import { listTeacherSections } from "../../classes/services/classes.service.js";
import type { CreateTeacherInput, ListTeachersQuery, UpdateMeInput, UpdateTeacherInput } from "../validators/teacher.validator.js";
import type { ListSectionsQuery } from "../../classes/validators/classes.validator.js";

function mapConflict(error: unknown, employeeId?: string | null): never {
  if (isPrismaError(error, "P2002")) {
    const msg = String((error as Error).message);
    if (msg.includes("employeeId")) {
      throw new AppError("CONFLICT", `The employee ID '${employeeId}' is already in use.`, 409);
    }
    throw new AppError("CONFLICT", "This user already has a teacher profile at this school.", 409);
  }
  throw error;
}

/**
 * Creates the teacher profile for a registered user and grants them the school's TEACHER
 * role if they don't hold it yet, so one call fully onboards a teacher.
 */
export async function createTeacherProfile(schoolId: string, data: CreateTeacherInput) {
  const { userId, email, ...profile } = data;
  const user = await confirmedUser(userId ? { id: userId } : { email: email! });

  const role = await prisma.role.findUnique({ where: { schoolId_name: { schoolId, name: TEACHER } }, select: { id: true } });
  if (!role) throw new AppError("INTERNAL", "TEACHER role is missing for this school; run the seed.", 500);

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.userRole.upsert({
        where: { userId_roleId: { userId: user.id, roleId: role.id } },
        update: {},
        create: { userId: user.id, roleId: role.id, schoolId },
      });
      const teacher = await teacherRepo.createTeacherProfile(tx, schoolId, { userId: user.id, ...profile });
      await recordAudit(
        { schoolId, action: "teacher.create", entityType: "Teacher", entityId: teacher.id, newValues: teacher },
        tx
      );
      return teacher;
    });
  } catch (error) {
    mapConflict(error, data.employeeId);
  }
}

export async function listTeachers(schoolId: string, q: ListTeachersQuery) {
  const { items, total } = await teacherRepo.listTeachers(schoolId, q);
  return { items, meta: pageMeta(total, q) };
}

export async function getTeacherById(schoolId: string, teacherId: string) {
  const teacher = await teacherRepo.getTeacherById(schoolId, teacherId);
  if (!teacher) throw new AppError("NOT_FOUND", "Teacher profile not found.", 404);
  return teacher;
}

export async function getMyTeacherProfile(schoolId: string, userId: string) {
  const teacher = await teacherRepo.getTeacherByUserId(schoolId, userId);
  if (!teacher) throw new AppError("NOT_FOUND", "You do not have a teacher profile in this school.", 404);
  return teacher;
}

/** Sections the signed-in teacher teaches or is class teacher of (defaults to the current year). */
export async function getMySections(schoolId: string, userId: string, q: ListSectionsQuery) {
  const teacher = await getMyTeacherProfile(schoolId, userId);
  const academicYearId =
    q.academicYearId ??
    (await prisma.academicYear.findFirst({ where: { schoolId, isCurrent: true }, select: { id: true } }))?.id;
  if (!academicYearId) return [];
  return listTeacherSections(schoolId, teacher.id, { ...q, academicYearId });
}

export async function updateTeacher(schoolId: string, teacherId: string, data: UpdateTeacherInput) {
  const before = await getTeacherById(schoolId, teacherId);
  try {
    return await prisma.$transaction(async (tx) => {
      const teacher = await teacherRepo.updateTeacher(tx, schoolId, teacherId, data);

      // Deactivation revokes the TEACHER role (and so all teacher access); reactivation restores it.
      if (data.isActive !== undefined && data.isActive !== before.isActive) {
        const role = await tx.role.findUnique({ where: { schoolId_name: { schoolId, name: TEACHER } }, select: { id: true } });
        if (role && data.isActive) {
          await tx.userRole.upsert({
            where: { userId_roleId: { userId: before.userId, roleId: role.id } },
            update: {},
            create: { userId: before.userId, roleId: role.id, schoolId },
          });
        } else if (role) {
          await tx.userRole.deleteMany({ where: { userId: before.userId, roleId: role.id } });
        }
      }
      await recordAudit(
        {
          schoolId,
          action: "teacher.update",
          entityType: "Teacher",
          entityId: teacherId,
          oldValues: { employeeId: before.employeeId, designation: before.designation, isActive: before.isActive, firstName: before.firstName, lastName: before.lastName, phone: before.phone },
          newValues: data,
        },
        tx
      );
      return teacher;
    });
  } catch (error) {
    mapConflict(error, data.employeeId);
  }
}

/** A teacher edits their own name, phone and qualifications (not their employment details). */
export async function updateMyProfile(schoolId: string, userId: string, data: UpdateMeInput) {
  const me = await getMyTeacherProfile(schoolId, userId);
  return prisma.$transaction(async (tx) => {
    const teacher = await teacherRepo.updateTeacher(tx, schoolId, me.id, data);
    await recordAudit(
      { schoolId, action: "teacher.update_self", entityType: "Teacher", entityId: me.id, oldValues: { firstName: me.firstName, lastName: me.lastName, phone: me.phone, qualifications: me.qualifications }, newValues: data },
      tx
    );
    return teacher;
  });
}
