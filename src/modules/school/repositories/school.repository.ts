import { prisma } from "../../../lib/prisma.js";
import type { School } from "../../../generated/prisma/client.js";
import { SCHOOL_ADMIN } from "../../../config/roles.config.js";
import { syncRolesForSchool } from "../../../seeding/rbac.seeding.js";
import { recordAudit } from "../../audit/services/audit.service.js";

/** A school row without the logo bytes (served separately by the logo route). */
export type SchoolRow = Omit<School, "logo">;

export async function findSchoolById(id: string): Promise<SchoolRow | null> {
  return prisma.school.findUnique({ where: { id }, omit: { logo: true } });
}

/** Schools the user holds at least one role in ("Switch School" dropdown). */
export async function findSchoolsByUserId(userId: string): Promise<SchoolRow[]> {
  return prisma.school.findMany({
    omit: { logo: true },
    where: { users: { some: { userId } } },
    orderBy: { name: "asc" },
  });
}

export async function updateSchool(id: string, data: { name?: string; brandColor?: string | null }): Promise<SchoolRow> {
  return prisma.school.update({ where: { id }, data, omit: { logo: true } });
}

/** Create school + default roles + creator as SCHOOL_ADMIN, all-or-nothing. */
export async function createSchoolWithAdmin(data: { name: string; creatorUserId: string; brandColor?: string | null }): Promise<SchoolRow> {
  return prisma.$transaction(async (tx) => {
    const school = await tx.school.create({ data: { name: data.name, brandColor: data.brandColor ?? null }, omit: { logo: true } });
    const roles = await syncRolesForSchool(school.id, tx);
    const adminRole = roles.get(SCHOOL_ADMIN);
    if (!adminRole) throw new Error("Critical: SCHOOL_ADMIN role blueprint is missing");

    await tx.userRole.create({
      data: { userId: data.creatorUserId, roleId: adminRole.id, schoolId: school.id },
    });
    await recordAudit(
      { schoolId: school.id, action: "school.create", entityType: "School", entityId: school.id, newValues: school },
      tx
    );
    return school;
  });
}
