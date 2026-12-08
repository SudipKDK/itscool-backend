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
 * or guardian of an enrolled student).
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
  return {
    schoolId,
    OR: [
      { audience: "SCHOOL" },
      { audience: "GRADE", gradeId: { in: [...new Set(sections.map((s) => s.gradeId))] } },
      { audience: "SECTION", sectionId: { in: sections.map((s) => s.id) } },
    ],
  };
}

const select = (userId: string) =>
  ({
    id: true,
    title: true,
    body: true,
    audience: true,
    createdAt: true,
    updatedAt: true,
    grade: { select: { id: true, name: true } },
    section: { select: { id: true, name: true, grade: { select: { name: true } } } },
    author: { select: { email: true } },
    reads: { where: { userId }, select: { readAt: true } },
    _count: { select: { reads: true } },
  }) satisfies Prisma.AnnouncementSelect;

type Row = Prisma.AnnouncementGetPayload<{ select: ReturnType<typeof select> }>;
/** readCount is for those who post notices; families and students only learn whether they read it. */
const shape = ({ reads, _count, ...a }: Row, withReadCount: boolean) => ({ ...a, readAt: reads[0]?.readAt ?? null, ...(withReadCount && { readCount: _count.reads }) });
const seesReadCount = (schoolId: string, userId: string) => hasPermission(schoolId, userId, "announcement.create");

export async function createAnnouncement(schoolId: string, authorId: string, data: CreateAnnouncementInput) {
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
  const [rows, total, unread, withReadCount] = await Promise.all([
    prisma.announcement.findMany({ where, select: select(userId), orderBy: { createdAt: "desc" }, ...pageArgs(q) }),
    prisma.announcement.count({ where }),
    prisma.announcement.count({ where: { AND: [visible, { reads: { none: { userId } } }] } }),
    seesReadCount(schoolId, userId),
  ]);
  return { items: rows.map((r) => shape(r, withReadCount)), meta: { ...pageMeta(total, q), unread } };
}

async function getVisible(schoolId: string, userId: string, id: string) {
  const a = await prisma.announcement.findFirst({ where: { AND: [await visibility(schoolId, userId), { id }] }, select: select(userId) });
  if (!a) throw new AppError("NOT_FOUND", "Announcement not found.", 404);
  return a;
}

export async function getAnnouncement(schoolId: string, userId: string, id: string) {
  return shape(await getVisible(schoolId, userId, id), await seesReadCount(schoolId, userId));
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
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.announcement.updateMany({ where: { id, schoolId }, data });
    if (count === 0) throw new AppError("NOT_FOUND", "Announcement not found.", 404);
    await recordAudit({ schoolId, action: "announcement.update", entityType: "Announcement", entityId: id, newValues: data }, tx);
  });
  return getAnnouncement(schoolId, userId, id);
}

export async function deleteAnnouncement(schoolId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.announcement.deleteMany({ where: { id, schoolId } });
    if (count === 0) throw new AppError("NOT_FOUND", "Announcement not found.", 404);
    await recordAudit({ schoolId, action: "announcement.delete", entityType: "Announcement", entityId: id }, tx);
  });
}
