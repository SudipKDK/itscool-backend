import { AppError } from "../../../utils/AppError.js";
import { prisma } from "../../../lib/prisma.js";
import { assertInSchool } from "../../../utils/tenant.js";
import { pageArgs, pageMeta } from "../../../utils/pagination.js";
import { SCHOOL_ADMIN } from "../../../config/roles.config.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import { hasPermission } from "../../../middleware/auth/authorize.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { CreateAnnouncementInput, ListAnnouncementsQuery } from "../validators/announcement.validator.js";

// shortcut: repository layer folded in; queries are announcement-specific.

/**
 * Which announcements a user may see: admins all; everyone else school-wide ones plus those for
 * the grades/sections they are connected to in the current year (teacher, enrolled student,
 * or guardian of an enrolled student), and only notices meant for one of their roles (or for everyone).
 */
async function visibility(schoolId: string, userId: string): Promise<Prisma.AnnouncementWhereInput> {
  const admin = await prisma.userRole.findFirst({ where: { userId, schoolId, role: { name: SCHOOL_ADMIN } }, select: { id: true } });
  if (admin) return { schoolId };

  const current = { academicYear: { isCurrent: true } };
  const activeEnrollmentOf = (who: Prisma.StudentWhereInput) => ({
    enrollments: { some: { status: "ACTIVE" as const, student: who } },
  });
  const sections = await prisma.section.findMany({
    where: {
      schoolId,
      ...current,
      OR: [
        { classTeacher: { userId } },
        { classSubjects: { some: { teacher: { userId } } } },
        activeEnrollmentOf({ userId }),
        activeEnrollmentOf({ guardians: { some: { guardian: { userId } } } }),
      ],
    },
    select: { id: true, gradeId: true },
  });
  const roles = await prisma.role.findMany({ where: { schoolId, users: { some: { userId, schoolId } } }, select: { name: true } });
  return {
    schoolId,
    AND: [
      {
        OR: [
          { audience: "SCHOOL" },
          { audience: "GRADE", gradeId: { in: [...new Set(sections.map((s) => s.gradeId))] } },
          { audience: "SECTION", sectionId: { in: sections.map((s) => s.id) } },
        ],
      },
      { OR: [{ roles: { isEmpty: true } }, { roles: { hasSome: roles.map((r) => r.name) } }, { authorId: userId }] },
    ],
  };
}

const select = (userId: string) =>
  ({
    id: true,
    title: true,
    body: true,
    audience: true,
    roles: true,
    createdAt: true,
    updatedAt: true,
    grade: { select: { id: true, name: true } },
    section: { select: { id: true, name: true, grade: { select: { name: true } } } },
    author: { select: { email: true } },
    authorId: true,
    reads: { where: { userId }, select: { readAt: true } },
    _count: { select: { reads: true } },
  }) satisfies Prisma.AnnouncementSelect;

type Row = Prisma.AnnouncementGetPayload<{ select: ReturnType<typeof select> }>;
/** readCount is for those who post notices; families and students only learn whether they read it. */
const shape = ({ reads, _count, ...a }: Row, withReadCount: boolean) => ({ ...a, readAt: reads[0]?.readAt ?? null, ...(withReadCount && { readCount: _count.reads }) });
const isAdmin = async (schoolId: string, userId: string) =>
  !!(await prisma.userRole.findFirst({ where: { userId, schoolId, role: { name: SCHOOL_ADMIN } }, select: { id: true } }));
/** Admins see read counts on every notice; teachers only on the ones they posted. */
const readCountFor = async (schoolId: string, userId: string) => {
  if (!(await hasPermission(schoolId, userId, "announcement.create"))) return () => false;
  if (await isAdmin(schoolId, userId)) return () => true;
  return (a: { authorId?: string | null }) => a.authorId === userId;
};

/**
 * Teachers post only to a section they are class teacher of (this year), and change or remove only their own notices.
 * Admins: anything.
 */
async function assertMayPost(schoolId: string, userId: string, data: CreateAnnouncementInput) {
  if (await isAdmin(schoolId, userId)) return;
  const own = data.audience === "SECTION" && data.sectionId
    ? await prisma.section.findFirst({ where: { id: data.sectionId, schoolId, academicYear: { isCurrent: true }, classTeacher: { userId, isActive: true } }, select: { id: true } })
    : null;
  if (!own) throw new AppError("FORBIDDEN", "Teachers can post notices only to a class they are class teacher of.", 403);
}

async function assertOwnNotice(schoolId: string, userId: string, id: string) {
  if (await isAdmin(schoolId, userId)) return;
  const a = await prisma.announcement.findFirst({ where: { id, schoolId }, select: { authorId: true } });
  if (!a) throw new AppError("NOT_FOUND", "Announcement not found.", 404);
  if (a.authorId !== userId) throw new AppError("FORBIDDEN", "You can only change notices you posted.", 403);
}

export async function createAnnouncement(schoolId: string, authorId: string, data: CreateAnnouncementInput) {
  await assertMayPost(schoolId, authorId, data);
  if (data.gradeId) await assertInSchool(prisma.grade, schoolId, data.gradeId, "Grade");
  if (data.sectionId) await assertInSchool(prisma.section, schoolId, data.sectionId, "Section");
  return prisma.$transaction(async (tx) => {
    const a = await tx.announcement.create({ data: { schoolId, authorId, ...data }, select: select(authorId) });
    await recordAudit({ schoolId, action: "announcement.create", entityType: "Announcement", entityId: a.id, newValues: data }, tx);
    return shape(a, true);
  });
}

export async function listAnnouncements(schoolId: string, userId: string, q: ListAnnouncementsQuery) {
  const visible = await visibility(schoolId, userId);
  const where: Prisma.AnnouncementWhereInput = q.unread ? { AND: [visible, { reads: { none: { userId } } }] } : visible;
  const [rows, total, unread, seesCount] = await Promise.all([
    prisma.announcement.findMany({ where, select: select(userId), orderBy: { createdAt: "desc" }, ...pageArgs(q) }),
    prisma.announcement.count({ where }),
    prisma.announcement.count({ where: { AND: [visible, { reads: { none: { userId } } }] } }),
    readCountFor(schoolId, userId),
  ]);
  return { items: rows.map((r) => shape(r, seesCount(r))), meta: { ...pageMeta(total, q), unread } };
}

async function getVisible(schoolId: string, userId: string, id: string) {
  const a = await prisma.announcement.findFirst({ where: { AND: [await visibility(schoolId, userId), { id }] }, select: select(userId) });
  if (!a) throw new AppError("NOT_FOUND", "Announcement not found.", 404);
  return a;
}

export async function getAnnouncement(schoolId: string, userId: string, id: string) {
  const a = await getVisible(schoolId, userId, id);
  return shape(a, (await readCountFor(schoolId, userId))(a));
}

export async function markRead(schoolId: string, userId: string, id: string) {
  await getVisible(schoolId, userId, id);
  await prisma.announcementRead.upsert({
    where: { announcementId_userId: { announcementId: id, userId } },
    update: {},
    create: { announcementId: id, userId },
  });
}

export async function updateAnnouncement(schoolId: string, userId: string, id: string, data: { title?: string; body?: string }) {
  await assertOwnNotice(schoolId, userId, id);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.announcement.updateMany({ where: { id, schoolId }, data });
    if (count === 0) throw new AppError("NOT_FOUND", "Announcement not found.", 404);
    await recordAudit({ schoolId, action: "announcement.update", entityType: "Announcement", entityId: id, newValues: data }, tx);
  });
  return getAnnouncement(schoolId, userId, id);
}

export async function deleteAnnouncement(schoolId: string, userId: string, id: string) {
  await assertOwnNotice(schoolId, userId, id);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.announcement.deleteMany({ where: { id, schoolId } });
    if (count === 0) throw new AppError("NOT_FOUND", "Announcement not found.", 404);
    await recordAudit({ schoolId, action: "announcement.delete", entityType: "Announcement", entityId: id }, tx);
  });
}

type Reader = { userId: string; name: string; role: "TEACHER" | "STUDENT" | "GUARDIAN" | "STAFF" };

/**
 * Who a notice is meant for (by role, and by grade/section in the current year), split into who has read it and who
 * hasn't. Admins see every notice, so they aren't counted as missing; if they read it they show up as staff.
 */
export async function listReaders(schoolId: string, userId: string, id: string) {
  const visible = await getVisible(schoolId, userId, id);
  if (!(await readCountFor(schoolId, userId))(visible)) throw new AppError("FORBIDDEN", "You can see who read only the notices you posted.", 403);
  const a = await prisma.announcement.findFirst({ where: { id, schoolId }, select: { audience: true, roles: true, gradeId: true, sectionId: true, reads: { select: { userId: true, readAt: true, user: { select: { email: true } } } } } });
  if (!a) throw new AppError("NOT_FOUND", "Announcement not found.", 404);
  const wants = (role: string) => a.roles.length === 0 || a.roles.includes(role);

  // SCHOOL notices reach everyone holding the role; GRADE/SECTION ones only people connected to those sections.
  const scoped = a.audience !== "SCHOOL";
  const sectionIds = scoped
    ? (await prisma.section.findMany({ where: { schoolId, academicYear: { isCurrent: true }, ...(a.audience === "GRADE" ? { gradeId: a.gradeId! } : { id: a.sectionId! }) }, select: { id: true } })).map((x) => x.id)
    : [];
  const inScope = { status: "ACTIVE" as const, section: { id: { in: sectionIds } } };
  const enrolled = scoped ? { enrollments: { some: inScope } } : {};

  const [teachers, students, guardians] = await Promise.all([
    wants("TEACHER")
      ? prisma.teacher.findMany({
          where: { schoolId, isActive: true, ...(scoped && { OR: [{ sections: { some: { id: { in: sectionIds } } } }, { classSubjects: { some: { sectionId: { in: sectionIds } } } }] }) },
          select: { userId: true, user: { select: { email: true } } },
        })
      : [],
    wants("STUDENT") ? prisma.student.findMany({ where: { schoolId, userId: { not: null }, status: "ACTIVE", ...enrolled }, select: { userId: true, firstName: true, lastName: true } }) : [],
    wants("GUARDIAN")
      ? prisma.guardian.findMany({ where: { schoolId, userId: { not: null }, students: { some: { student: { status: "ACTIVE", ...enrolled } } } }, select: { userId: true, firstName: true, lastName: true } })
      : [],
  ]);
  const audience = new Map<string, Reader>();
  for (const t of teachers) audience.set(t.userId, { userId: t.userId, name: t.user.email, role: "TEACHER" });
  for (const p of students) audience.set(p.userId!, { userId: p.userId!, name: `${p.firstName} ${p.lastName}`, role: "STUDENT" });
  for (const g of guardians) audience.set(g.userId!, { userId: g.userId!, name: `${g.firstName} ${g.lastName}`, role: "GUARDIAN" });

  const readAt = new Map(a.reads.map((r) => [r.userId, r]));
  const byName = (x: Reader, y: Reader) => x.role.localeCompare(y.role) || x.name.localeCompare(y.name);
  return {
    read: a.reads
      .map((r) => ({ ...(audience.get(r.userId) ?? { userId: r.userId, name: r.user.email, role: "STAFF" as const }), readAt: r.readAt }))
      .sort((x, y) => +y.readAt - +x.readAt),
    notRead: [...audience.values()].filter((p) => !readAt.has(p.userId)).sort(byName),
  };
}
