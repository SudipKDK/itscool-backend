import { AppError } from "../../../utils/AppError.js";
import { pageArgs, pageMeta } from "../../../utils/pagination.js";
import { prisma, type Db } from "../../../lib/prisma.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type {
  CreateGuardianInput,
  UpdateGuardianInput,
  ListGuardiansQuery,
  LinkFlags,
} from "../validators/guardian.validator.js";

// shortcut: repository layer folded in; guardian queries are only used by this service.

export async function createGuardianInTx(db: Db, schoolId: string, data: CreateGuardianInput) {
  const guardian = await db.guardian.create({ data: { schoolId, ...data } });
  await recordAudit(
    { schoolId, action: "guardian.create", entityType: "Guardian", entityId: guardian.id, newValues: data },
    db
  );
  return guardian;
}

export const createGuardian = (schoolId: string, data: CreateGuardianInput) =>
  prisma.$transaction((tx) => createGuardianInTx(tx, schoolId, data));

export async function listGuardians(schoolId: string, q: ListGuardiansQuery) {
  const where: Prisma.GuardianWhereInput = {
    schoolId,
    ...(q.search && {
      OR: [
        { firstName: { contains: q.search, mode: "insensitive" } },
        { lastName: { contains: q.search, mode: "insensitive" } },
        { email: { contains: q.search, mode: "insensitive" } },
        { phone: { contains: q.search } },
      ],
    }),
  };
  const [items, total] = await Promise.all([
    prisma.guardian.findMany({
      where,
      include: { _count: { select: { students: true } } },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
      ...pageArgs(q),
    }),
    prisma.guardian.count({ where }),
  ]);
  return { items, meta: pageMeta(total, q) };
}

const guardianDetailInclude = {
  students: {
    select: {
      relationship: true,
      isPrimary: true,
      isEmergencyContact: true,
      canPickUp: true,
      student: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          admissionNumber: true,
          status: true,
          // Current class, so a guardian's portal can show where each child sits.
          enrollments: {
            where: { status: "ACTIVE" },
            orderBy: { enrolledAt: "desc" },
            take: 1,
            select: { id: true, rollNumber: true, section: { select: { id: true, name: true, grade: { select: { id: true, name: true } } } } },
          },
        },
      },
    },
  },
} satisfies Prisma.GuardianInclude;

export async function getGuardian(schoolId: string, id: string) {
  const guardian = await prisma.guardian.findFirst({ where: { id, schoolId }, include: guardianDetailInclude });
  if (!guardian) throw new AppError("NOT_FOUND", "Guardian not found.", 404);
  return guardian;
}

/** The signed-in user's own guardian profile in this school, with their linked children. */
export async function getMyGuardian(schoolId: string, userId: string) {
  const guardian = await prisma.guardian.findFirst({ where: { schoolId, userId }, include: guardianDetailInclude });
  if (!guardian) throw new AppError("NOT_FOUND", "No guardian profile is linked to your account in this school.", 404);
  return guardian;
}

export async function updateGuardian(schoolId: string, id: string, data: UpdateGuardianInput) {
  const before = await getGuardian(schoolId, id);
  return prisma.$transaction(async (tx) => {
    const guardian = await tx.guardian.update({ where: { id, schoolId }, data });
    await recordAudit(
      {
        schoolId,
        action: "guardian.update",
        entityType: "Guardian",
        entityId: id,
        oldValues: { firstName: before.firstName, lastName: before.lastName, email: before.email, phone: before.phone },
        newValues: data,
      },
      tx
    );
    return guardian;
  });
}

// ─── Student ↔ guardian links ────────────────────────────────────────────────

/** Link (or re-flag) a guardian to a student. A student has at most one primary guardian. */
export async function linkInTx(db: Db, schoolId: string, studentId: string, guardianId: string, flags: LinkFlags) {
  // Sequential: `db` may be a transaction, whose single connection can't run queries concurrently.
  const student = await db.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true } });
  const guardian = await db.guardian.findFirst({ where: { id: guardianId, schoolId }, select: { id: true } });
  if (!student) throw new AppError("NOT_FOUND", "Student not found.", 404);
  if (!guardian) throw new AppError("NOT_FOUND", "Guardian not found.", 404);

  if (flags.isPrimary) {
    await db.studentGuardian.updateMany({ where: { studentId, isPrimary: true }, data: { isPrimary: false } });
  }
  const link = await db.studentGuardian.upsert({
    where: { studentId_guardianId: { studentId, guardianId } },
    update: flags,
    create: { schoolId, studentId, guardianId, ...flags },
    include: { guardian: true },
  });
  await recordAudit(
    { schoolId, action: "student.guardian.link", entityType: "Student", entityId: studentId, newValues: { guardianId, ...flags } },
    db
  );
  return link;
}

export const linkGuardian = (schoolId: string, studentId: string, guardianId: string, flags: LinkFlags) =>
  prisma.$transaction((tx) => linkInTx(tx, schoolId, studentId, guardianId, flags));

export async function unlinkGuardian(schoolId: string, studentId: string, guardianId: string) {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.studentGuardian.deleteMany({ where: { schoolId, studentId, guardianId } });
    if (count === 0) throw new AppError("NOT_FOUND", "This guardian is not linked to the student.", 404);
    await recordAudit(
      { schoolId, action: "student.guardian.unlink", entityType: "Student", entityId: studentId, oldValues: { guardianId } },
      tx
    );
  });
}

/**
 * Link a guardian to a registered user account and grant the school's GUARDIAN role, so they can
 * sign in and receive in-app notifications.
 */
export async function linkUser(schoolId: string, guardianId: string, email: string) {
  const { userId: previousUserId } = await getGuardian(schoolId, guardianId);
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) throw new AppError("NOT_FOUND", `No account found for ${email}. They must register first.`, 404);
  const role = await prisma.role.findUnique({ where: { schoolId_name: { schoolId, name: "GUARDIAN" } }, select: { id: true } });
  if (!role) throw new AppError("INTERNAL", "GUARDIAN role is missing for this school; run the seed.", 500);

  try {
    return await prisma.$transaction(async (tx) => {
      const guardian = await tx.guardian.update({ where: { id: guardianId, schoolId }, data: { userId: user.id } });
      await tx.userRole.upsert({
        where: { userId_roleId: { userId: user.id, roleId: role.id } },
        update: {},
        create: { userId: user.id, roleId: role.id, schoolId },
      });
      // (schoolId, userId) is unique on Guardian, so the previous account is no longer a guardian here.
      if (previousUserId && previousUserId !== user.id) {
        await tx.userRole.deleteMany({ where: { userId: previousUserId, roleId: role.id } });
      }
      await recordAudit(
        { schoolId, action: "guardian.link_user", entityType: "Guardian", entityId: guardianId, oldValues: { userId: previousUserId }, newValues: { userId: user.id } },
        tx
      );
      return guardian;
    });
  } catch (error) {
    if (isPrismaError(error, "P2002")) {
      throw new AppError("CONFLICT", "That account is already linked to another guardian in this school.", 409);
    }
    throw error;
  }
}
