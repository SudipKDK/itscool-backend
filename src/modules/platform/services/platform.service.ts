/**
 * Platform administration across all schools (super admins only). Reads are aggregate counts plus
 * each school's admins; writes are limited to suspending/restoring a school and managing its
 * admins, each audited against that school. No access to a school's records themselves.
 */
import { AppError } from "../../../utils/AppError.js";
import { prisma } from "../../../lib/prisma.js";
import { SCHOOL_ADMIN } from "../../../config/roles.config.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import { addMemberToSchool, removeMemberRole } from "../../member/services/member.service.js";
import { confirmedUser } from "../../auth/services/accountSecurity.service.js";
import { createSchoolWithAdmin } from "../../school/repositories/school.repository.js";
import { modulesFrom } from "../../../middleware/auth/requireModule.js";
import { DEFAULT_MODULES, MODULES, PLANS, type ModuleId, type PlanId } from "../../../config/plans.config.js";
import type { Prisma } from "../../../generated/prisma/client.js";

const DAY = 86_400_000;
const toMap = <T extends { schoolId: string | null }>(rows: T[], value: (r: T) => number) =>
  new Map(rows.flatMap((r) => (r.schoolId ? [[r.schoolId, value(r)] as const] : [])));

export async function overview(now = new Date()) {
  const since = new Date(now.getTime() - 30 * DAY);
  const [schools, suspended, newSchools, users, verified, newUsers, students, teachers, subscriptions] = await Promise.all([
    prisma.school.count(),
    prisma.school.count({ where: { suspendedAt: { not: null } } }),
    prisma.school.count({ where: { createdAt: { gte: since } } }),
    prisma.user.count(),
    prisma.user.count({ where: { emailVerifiedAt: { not: null } } }),
    prisma.user.count({ where: { createdAt: { gte: since } } }),
    prisma.student.count({ where: { status: "ACTIVE", school: { suspendedAt: null } } }),
    prisma.teacher.count({ where: { isActive: true, school: { suspendedAt: null } } }),
    prisma.schoolSubscription.findMany({ where: { school: { suspendedAt: null } }, select: { plan: true } }),
  ]);
  // Monthly recurring revenue: active schools on a plan, at the plan's list price (paisa).
  const price = new Map<string, number>(PLANS.map((p) => [p.id, p.pricePerMonth]));
  return {
    schools: { total: schools, active: schools - suspended, suspended, newLast30Days: newSchools },
    users: { total: users, verified, newLast30Days: newUsers },
    activeStudents: students,
    activeTeachers: teachers,
    billing: { mrr: subscriptions.reduce((sum, s) => sum + (price.get(s.plan) ?? 0), 0), onPlans: subscriptions.length },
  };
}

/** Per-school counts and admins for a set of schools, in a fixed number of queries. */
async function enrich(schools: { id: string; name: string; createdAt: Date; suspendedAt: Date | null; suspendedReason: string | null }[]) {
  const ids = schools.map((s) => s.id);
  const [students, teachers, members, activity, logins, admins, subscriptions] = await Promise.all([
    prisma.student.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, status: "ACTIVE" }, _count: { _all: true } }),
    prisma.teacher.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, isActive: true }, _count: { _all: true } }),
    prisma.userRole.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids } }, _count: { userId: true } }),
    prisma.auditLog.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids } }, _max: { createdAt: true } }),
    // Sign-ins and session refreshes (each page load) count too: reading a school changes nothing.
    // shortcut: a member of several schools counts for each of them; track per-school sessions if that misleads.
    prisma.$queryRaw<{ schoolId: string; at: Date }[]>`
      SELECT ur."schoolId", max(u."lastSeenAt") AS at FROM "UserRole" ur JOIN "User" u ON u."id" = ur."userId"
      WHERE ur."schoolId" = ANY(${ids}) AND u."lastSeenAt" IS NOT NULL GROUP BY ur."schoolId"`,
    prisma.userRole.findMany({
      where: { schoolId: { in: ids }, role: { name: SCHOOL_ADMIN } },
      select: { schoolId: true, user: { select: { id: true, email: true } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.schoolSubscription.findMany({ where: { schoolId: { in: ids } }, select: { schoolId: true, plan: true, modules: true, updatedAt: true } }),
  ]);
  const subscriptionBy = new Map(subscriptions.map((s) => [s.schoolId, s]));
  const studentsBy = toMap(students, (r) => r._count._all);
  const teachersBy = toMap(teachers, (r) => r._count._all);
  const membersBy = toMap(members, (r) => r._count.userId);
  const lastBy = new Map(activity.flatMap((r) => (r.schoolId && r._max.createdAt ? [[r.schoolId, r._max.createdAt] as const] : [])));
  for (const l of logins) {
    const changed = lastBy.get(l.schoolId);
    if (!changed || l.at > changed) lastBy.set(l.schoolId, l.at);
  }
  return schools.map((s) => ({
    ...s,
    status: s.suspendedAt ? ("SUSPENDED" as const) : ("ACTIVE" as const),
    students: studentsBy.get(s.id) ?? 0,
    teachers: teachersBy.get(s.id) ?? 0,
    roleGrants: membersBy.get(s.id) ?? 0,
    lastActivityAt: lastBy.get(s.id) ?? null,
    admins: admins.filter((a) => a.schoolId === s.id).map((a) => a.user),
    // null: no plan set yet, so every module is on (see requireModule).
    subscription: subscriptionBy.has(s.id)
      ? { plan: subscriptionBy.get(s.id)!.plan, modules: modulesFrom(subscriptionBy.get(s.id)), updatedAt: subscriptionBy.get(s.id)!.updatedAt }
      : null,
  }));
}

// ─── Plans ───────────────────────────────────────────────────────────────────

export const catalog = () => ({ plans: PLANS, modules: MODULES, defaultModules: DEFAULT_MODULES });

/** Put a school on a plan with its modules (core modules are always on). */
export async function setSubscription(id: string, data: { plan: PlanId; modules: ModuleId[] }) {
  await getSchool(id);
  const modules = MODULES.filter((m) => m.core || data.modules.includes(m.id)).map((m) => m.id);
  await prisma.$transaction(async (tx) => {
    const before = await tx.schoolSubscription.findUnique({ where: { schoolId: id }, select: { plan: true, modules: true } });
    await tx.schoolSubscription.upsert({ where: { schoolId: id }, update: { plan: data.plan, modules }, create: { schoolId: id, plan: data.plan, modules } });
    await recordAudit({ schoolId: id, action: "platform.subscription", entityType: "School", entityId: id, oldValues: before, newValues: { plan: data.plan, modules } }, tx);
  });
  return getSchool(id);
}

const schoolSelect = { id: true, name: true, createdAt: true, suspendedAt: true, suspendedReason: true } satisfies Prisma.SchoolSelect;

export async function listSchools(q: { search?: string; status?: "ACTIVE" | "SUSPENDED" }) {
  const schools = await prisma.school.findMany({
    where: {
      ...(q.search && { name: { contains: q.search, mode: "insensitive" } }),
      ...(q.status === "ACTIVE" && { suspendedAt: null }),
      ...(q.status === "SUSPENDED" && { suspendedAt: { not: null } }),
    },
    select: schoolSelect,
    orderBy: { createdAt: "desc" },
    take: 500, // shortcut: no pagination; fine for hundreds of schools, page it beyond that
  });
  return enrich(schools);
}

export async function getSchool(id: string) {
  const school = await prisma.school.findUnique({ where: { id }, select: schoolSelect });
  if (!school) throw new AppError("NOT_FOUND", "School not found.", 404);
  const [[detail], year, recent] = await Promise.all([
    enrich([school]),
    prisma.academicYear.findFirst({ where: { schoolId: id, isCurrent: true }, select: { name: true } }),
    // Who did what, not the content: actions and entity types only.
    prisma.auditLog.findMany({
      where: { schoolId: id },
      select: { action: true, entityType: true, createdAt: true, actor: { select: { email: true } } },
      orderBy: { createdAt: "desc" },
      take: 15,
    }),
  ]);
  return { ...detail!, currentYear: year?.name ?? null, recentActivity: recent };
}

export async function suspendSchool(id: string, reason: string) {
  const school = await prisma.school.findUnique({ where: { id }, select: { suspendedAt: true } });
  if (!school) throw new AppError("NOT_FOUND", "School not found.", 404);
  if (school.suspendedAt) throw new AppError("CONFLICT", "This school is already suspended.", 409);
  await prisma.$transaction(async (tx) => {
    await tx.school.update({ where: { id }, data: { suspendedAt: new Date(), suspendedReason: reason } });
    await recordAudit({ schoolId: id, action: "platform.school_suspend", entityType: "School", entityId: id, newValues: { reason } }, tx);
  });
  return getSchool(id);
}

export async function restoreSchool(id: string) {
  const school = await prisma.school.findUnique({ where: { id }, select: { suspendedAt: true, suspendedReason: true } });
  if (!school) throw new AppError("NOT_FOUND", "School not found.", 404);
  if (!school.suspendedAt) throw new AppError("CONFLICT", "This school is not suspended.", 409);
  await prisma.$transaction(async (tx) => {
    await tx.school.update({ where: { id }, data: { suspendedAt: null, suspendedReason: null } });
    await recordAudit({ schoolId: id, action: "platform.school_restore", entityType: "School", entityId: id, oldValues: { suspendedAt: school.suspendedAt, reason: school.suspendedReason } }, tx);
  });
  return getSchool(id);
}

/** Reuses the school's own member rules (the person must have registered; the last admin stays). */
export async function addAdmin(id: string, email: string) {
  await getSchool(id);
  await addMemberToSchool(id, { email, roleName: SCHOOL_ADMIN });
  return getSchool(id);
}

export async function removeAdmin(id: string, userId: string) {
  await getSchool(id);
  await removeMemberRole(id, userId, SCHOOL_ADMIN);
  return getSchool(id);
}

/**
 * Onboard a school from the platform: the named user (who must already have an account) becomes its
 * first admin. The super admin is not added as a member.
 */
export async function createSchool(data: { name: string; brandColor?: string | null; adminEmail: string }) {
  const admin = await confirmedUser({ email: data.adminEmail });
  const school = await createSchoolWithAdmin({ name: data.name, brandColor: data.brandColor, creatorUserId: admin.id });
  return getSchool(school.id);
}
