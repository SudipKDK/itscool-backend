import { prisma, type Db } from "../lib/prisma.js";
import { DEFAULT_ROLES } from "../config/roles.config.js";

/**
 * Idempotently ensure a school has every default role with at least its default permissions.
 * Additive only: permissions an admin granted on top of the defaults are kept.
 */
export async function syncRolesForSchool(schoolId: string, db: Db = prisma) {
  const roles = new Map<string, { id: string }>();
  for (const [name, permissions] of Object.entries(DEFAULT_ROLES)) {
    const role = await db.role.upsert({
      where: { schoolId_name: { schoolId, name } },
      update: {},
      create: { schoolId, name },
      select: { id: true },
    });
    await db.rolePermission.createMany({
      data: permissions.map((permission) => ({ roleId: role.id, permission })),
      skipDuplicates: true,
    });
    roles.set(name, role);
  }
  return roles;
}

/** Platform-level role (schoolId = null). Compound uniques with NULL can't be upserted, so find first. */
export async function seedSuperAdmin() {
  const existing = await prisma.role.findFirst({ where: { schoolId: null, name: "SUPER_ADMIN" } });
  if (!existing) {
    await prisma.role.create({ data: { schoolId: null, name: "SUPER_ADMIN" } });
  }
}
