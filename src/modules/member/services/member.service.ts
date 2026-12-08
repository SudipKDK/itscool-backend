/**
 * Member Service: assigns users (by email) to roles within a school.
 * Uses Prisma directly: these are small cross-domain queries (User + Role + UserRole).
 */
import { AppError } from "../../../utils/AppError.js";
import { prisma, serializable } from "../../../lib/prisma.js";
import { SCHOOL_ADMIN } from "../../../config/roles.config.js";
import { pageArgs, pageMeta } from "../../../utils/pagination.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { AddMemberInput, ListMembersQuery } from "../validators/member.validator.js";

export async function addMemberToSchool(schoolId: string, data: AddMemberInput) {
  const user = await prisma.user.findUnique({ where: { email: data.email }, select: { id: true, email: true } });
  if (!user) {
    throw new AppError("NOT_FOUND", `No user found with email ${data.email}. They must register first.`, 404);
  }

  const role = await prisma.role.findUnique({
    where: { schoolId_name: { schoolId, name: data.roleName } },
    select: { id: true, name: true },
  });
  if (!role) {
    throw new AppError("NOT_FOUND", `The role '${data.roleName}' does not exist in this school.`, 404);
  }

  const userRole = await prisma.$transaction(async (tx) => {
    const ur = await tx.userRole.upsert({
      where: { userId_roleId: { userId: user.id, roleId: role.id } },
      update: {},
      create: { userId: user.id, roleId: role.id, schoolId },
    });
    await recordAudit(
      { schoolId, action: "member.add", entityType: "User", entityId: user.id, newValues: { role: role.name } },
      tx
    );
    return ur;
  });

  return { userId: user.id, email: user.email, role: role.name, assignedAt: userRole.createdAt };
}

export async function listMembers(schoolId: string, q: ListMembersQuery) {
  const where: Prisma.UserWhereInput = {
    roles: { some: { schoolId, ...(q.role && { role: { name: q.role } }) } },
    ...(q.search && { email: { contains: q.search, mode: "insensitive" } }),
  };
  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      select: {
        id: true,
        email: true,
        createdAt: true,
        roles: { where: { schoolId }, select: { createdAt: true, role: { select: { name: true } } } },
      },
      orderBy: { email: "asc" },
      ...pageArgs(q),
    }),
    prisma.user.count({ where }),
  ]);

  return {
    items: users.map((u) => ({
      userId: u.id,
      email: u.email,
      roles: u.roles.map((r) => r.role.name),
      createdAt: u.createdAt,
    })),
    meta: pageMeta(total, q),
  };
}

export async function removeMemberRole(schoolId: string, userId: string, roleName: string) {
  // Serializable so two admins removing each other concurrently can't leave zero admins.
  await serializable(async (tx) => {
      const ur = await tx.userRole.findFirst({
        where: { userId, schoolId, role: { name: roleName } },
        select: { id: true },
      });
      if (!ur) throw new AppError("NOT_FOUND", "This user does not hold that role in this school.", 404);

      if (roleName === SCHOOL_ADMIN) {
        const admins = await tx.userRole.count({ where: { schoolId, role: { name: SCHOOL_ADMIN } } });
        if (admins <= 1) throw new AppError("CONFLICT", "Cannot remove the last school admin.", 409);
      }

      await tx.userRole.delete({ where: { id: ur.id } });
      await recordAudit(
        { schoolId, action: "member.remove", entityType: "User", entityId: userId, oldValues: { role: roleName } },
        tx
      );
  });
}
