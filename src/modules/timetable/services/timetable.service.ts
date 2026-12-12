import { AppError } from "../../../utils/AppError.js";
import { assertInSchool } from "../../../utils/tenant.js";
import { prisma, serializable, type Db } from "../../../lib/prisma.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type {
  CreateEntryInput,
  UpdateEntryInput,
  ListEntriesQuery,
  DayOfWeekValue,
  CloneInput,
} from "../validators/timetable.validator.js";

// shortcut: repository layer folded in; the queries are timetable-specific and used only here.

const entryInclude = {
  section: { select: { id: true, name: true, grade: { select: { id: true, name: true } } } },
  classSubject: {
    select: {
      id: true,
      subject: { select: { id: true, name: true, code: true } },
      teacher: { select: { id: true, user: { select: { id: true, email: true } } } },
    },
  },
  room: { select: { id: true, name: true } },
  period: { select: { id: true, name: true } },
} satisfies Prisma.TimetablePeriodInclude;

type Slot = {
  sectionId: string | null; // null: ignore the section dimension
  academicYearId: string;
  teacherId: string | null;
  roomId: string | null;
  dayOfWeek: DayOfWeekValue;
  startTime: string;
  endTime: string;
};

/**
 * Two entries overlap when existing.start < new.end AND existing.end > new.start.
 * Only entries in the same academic year can clash (sections belong to one year).
 */
async function assertNoConflict(db: Db, schoolId: string, s: Slot, excludeId?: string) {
  const conflict = await db.timetablePeriod.findFirst({
    where: {
      schoolId,
      dayOfWeek: s.dayOfWeek,
      startTime: { lt: s.endTime },
      endTime: { gt: s.startTime },
      section: { academicYearId: s.academicYearId },
      ...(excludeId && { NOT: { id: excludeId } }),
      OR: [
        ...(s.sectionId ? [{ sectionId: s.sectionId }] : []),
        ...(s.teacherId ? [{ classSubject: { teacherId: s.teacherId } }] : []),
        ...(s.roomId ? [{ roomId: s.roomId }] : []),
      ],
    },
    include: entryInclude,
  });
  if (!conflict) return;

  const when = `${conflict.startTime}-${conflict.endTime} on ${s.dayOfWeek}`;
  const what = `${conflict.classSubject.subject.name} (${conflict.section.grade.name} ${conflict.section.name})`;
  if (conflict.sectionId === s.sectionId) {
    throw new AppError("CONFLICT", `Section schedule conflict: already has ${what} at ${when}.`, 409);
  }
  if (s.teacherId && conflict.classSubject.teacher?.id === s.teacherId) {
    throw new AppError("CONFLICT", `Teacher schedule conflict: already teaching ${what} at ${when}.`, 409);
  }
  throw new AppError("CONFLICT", `Room conflict: ${conflict.room?.name ?? "room"} is used by ${what} at ${when}.`, 409);
}

async function resolveTimes(schoolId: string, b: { periodId?: string; startTime?: string; endTime?: string }) {
  if (!b.periodId) return { periodId: null, startTime: b.startTime!, endTime: b.endTime! };
  const period = await prisma.period.findFirst({ where: { id: b.periodId, schoolId } });
  if (!period) throw new AppError("NOT_FOUND", "Period not found.", 404);
  if (period.isBreak) throw new AppError("BAD_REQUEST", "Cannot schedule a class in a break period.", 400);
  return { periodId: period.id, startTime: period.startTime, endTime: period.endTime };
}

async function getClassSubject(schoolId: string, classSubjectId: string, db: Db = prisma) {
  const cs = await db.classSubject.findFirst({
    where: { id: classSubjectId, schoolId },
    select: { id: true, sectionId: true, teacherId: true, section: { select: { academicYearId: true } } },
  });
  if (!cs) throw new AppError("NOT_FOUND", "Class subject not found.", 404);
  return cs;
}

export async function createEntry(schoolId: string, data: CreateEntryInput) {
  const [cs, times] = await Promise.all([
    getClassSubject(schoolId, data.classSubjectId),
    resolveTimes(schoolId, data),
    data.roomId && assertInSchool(prisma.room, schoolId, data.roomId, "Room"),
  ]);
  const roomId = data.roomId ?? null;

  // Serializable: concurrent bookings of the same slot can't both pass the conflict check.
  return serializable(async (tx) => {
    await assertNoConflict(tx, schoolId, {
      sectionId: cs.sectionId,
      academicYearId: cs.section.academicYearId,
      teacherId: cs.teacherId,
      roomId,
      dayOfWeek: data.dayOfWeek,
      ...times,
    });
    const entry = await tx.timetablePeriod.create({
      data: { schoolId, sectionId: cs.sectionId, classSubjectId: cs.id, roomId, dayOfWeek: data.dayOfWeek, ...times },
      include: entryInclude,
    });
    await recordAudit({ schoolId, action: "timetable.create", entityType: "TimetablePeriod", entityId: entry.id, newValues: { sectionId: cs.sectionId, classSubjectId: cs.id, roomId, dayOfWeek: data.dayOfWeek, ...times } }, tx);
    return entry;
  });
}

export async function updateEntry(schoolId: string, id: string, data: UpdateEntryInput) {
  const existing = await prisma.timetablePeriod.findFirst({ where: { id, schoolId }, select: { classSubjectId: true, roomId: true, dayOfWeek: true, startTime: true, endTime: true } });
  if (!existing) throw new AppError("NOT_FOUND", "Timetable entry not found.", 404);

  const [cs, times] = await Promise.all([
    getClassSubject(schoolId, existing.classSubjectId),
    resolveTimes(schoolId, data),
    data.roomId && assertInSchool(prisma.room, schoolId, data.roomId, "Room"),
  ]);
  const roomId = data.roomId ?? null;

  return serializable(async (tx) => {
    await assertNoConflict(
      tx,
      schoolId,
      {
        sectionId: cs.sectionId,
        academicYearId: cs.section.academicYearId,
        teacherId: cs.teacherId,
        roomId,
        dayOfWeek: data.dayOfWeek,
        ...times,
      },
      id
    );
    const entry = await tx.timetablePeriod.update({
      where: { id, schoolId },
      data: { roomId, dayOfWeek: data.dayOfWeek, ...times },
      include: entryInclude,
    });
    const { classSubjectId: _, ...before } = existing;
    await recordAudit({ schoolId, action: "timetable.update", entityType: "TimetablePeriod", entityId: id, oldValues: before, newValues: { roomId, dayOfWeek: data.dayOfWeek, ...times } }, tx);
    return entry;
  });
}

/**
 * Before giving a class subject a new teacher, make sure none of its scheduled entries
 * clash with that teacher's existing timetable.
 */
export async function assertTeacherFreeForClassSubject(db: Db, schoolId: string, classSubjectId: string, teacherId: string) {
  const cs = await getClassSubject(schoolId, classSubjectId, db);
  const entries = await db.timetablePeriod.findMany({ where: { classSubjectId, schoolId } });
  for (const e of entries) {
    await assertNoConflict(
      db,
      schoolId,
      {
        sectionId: null, // only the teacher dimension matters here
        academicYearId: cs.section.academicYearId,
        teacherId,
        roomId: null,
        dayOfWeek: e.dayOfWeek,
        startTime: e.startTime,
        endTime: e.endTime,
      },
      e.id
    );
  }
}

const ORDER: Prisma.TimetablePeriodOrderByWithRelationInput[] = [{ dayOfWeek: "asc" }, { startTime: "asc" }];

export async function listEntries(schoolId: string, q: ListEntriesQuery) {
  return prisma.timetablePeriod.findMany({
    where: {
      schoolId,
      ...(q.sectionId && { sectionId: q.sectionId }),
      ...(q.roomId && { roomId: q.roomId }),
      ...(q.teacherId && { classSubject: { teacherId: q.teacherId } }),
      ...(q.dayOfWeek && { dayOfWeek: q.dayOfWeek }),
    },
    include: entryInclude,
    orderBy: ORDER,
  });
}

/** The signed-in teacher's own timetable for the school's current academic year. */
export async function listMyEntries(schoolId: string, userId: string, dayOfWeek?: DayOfWeekValue) {
  const teacher = await prisma.teacher.findFirst({ where: { schoolId, userId }, select: { id: true } });
  if (!teacher) throw new AppError("NOT_FOUND", "You do not have a teacher profile in this school.", 404);
  return prisma.timetablePeriod.findMany({
    where: {
      schoolId,
      classSubject: { teacherId: teacher.id },
      section: { academicYear: { isCurrent: true } },
      ...(dayOfWeek && { dayOfWeek }),
    },
    include: entryInclude,
    orderBy: ORDER,
  });
}

export async function deleteEntry(schoolId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    const before = await tx.timetablePeriod.findFirst({ where: { id, schoolId }, select: { sectionId: true, classSubjectId: true, dayOfWeek: true, startTime: true, endTime: true } });
    const { count } = await tx.timetablePeriod.deleteMany({ where: { id, schoolId } });
    if (count === 0 || !before) throw new AppError("NOT_FOUND", "Timetable entry not found.", 404);
    await recordAudit({ schoolId, action: "timetable.delete", entityType: "TimetablePeriod", entityId: id, oldValues: before }, tx);
  });
}

/**
 * Copy one section's weekly timetable into another, typically last year's 8A into this year's 8A.
 * Subjects the target lacks are added with the source teacher (if still active); subjects it
 * already has keep their own teacher. Every lesson passes the normal conflict check, all or nothing.
 */
export async function cloneTimetable(schoolId: string, { fromSectionId, toSectionId, replace }: CloneInput) {
  return serializable(async (tx) => {
    const [from, to] = await Promise.all(
      [fromSectionId, toSectionId].map((id) => tx.section.findFirst({ where: { id, schoolId }, select: { id: true, academicYearId: true } }))
    );
    if (!from || !to) throw new AppError("NOT_FOUND", "Section not found.", 404);

    const source = await tx.timetablePeriod.findMany({
      where: { schoolId, sectionId: from.id },
      include: { classSubject: { select: { subjectId: true, teacher: { select: { id: true, isActive: true } } } } },
      orderBy: ORDER,
    });
    if (!source.length) throw new AppError("BAD_REQUEST", "The source section has no timetable to copy.", 400);

    const existing = await tx.timetablePeriod.count({ where: { schoolId, sectionId: to.id } });
    if (existing && !replace) {
      throw new AppError("CONFLICT", `The target section already has ${existing} lesson(s). Choose replace to overwrite them.`, 409);
    }
    if (existing) await tx.timetablePeriod.deleteMany({ where: { schoolId, sectionId: to.id } });

    // subjectId -> target class subject, creating the ones the target section doesn't have yet.
    const targetSubjects = new Map(
      (await tx.classSubject.findMany({ where: { schoolId, sectionId: to.id }, select: { id: true, subjectId: true, teacherId: true } })).map((c) => [c.subjectId, c])
    );
    let subjectsAdded = 0;
    for (const { classSubject: src } of source) {
      if (targetSubjects.has(src.subjectId)) continue;
      const teacherId = src.teacher?.isActive ? src.teacher.id : null;
      const created = await tx.classSubject.create({ data: { schoolId, sectionId: to.id, subjectId: src.subjectId, teacherId }, select: { id: true, subjectId: true, teacherId: true } });
      targetSubjects.set(src.subjectId, created);
      subjectsAdded++;
    }

    for (const e of source) {
      const cs = targetSubjects.get(e.classSubject.subjectId)!;
      const slot = { dayOfWeek: e.dayOfWeek, startTime: e.startTime, endTime: e.endTime };
      await assertNoConflict(tx, schoolId, { sectionId: to.id, academicYearId: to.academicYearId, teacherId: cs.teacherId, roomId: e.roomId, ...slot });
      await tx.timetablePeriod.create({ data: { schoolId, sectionId: to.id, classSubjectId: cs.id, roomId: e.roomId, periodId: e.periodId, ...slot } });
    }

    await recordAudit(
      { schoolId, action: "timetable.clone", entityType: "Section", entityId: to.id, oldValues: { lessons: existing }, newValues: { fromSectionId: from.id, lessons: source.length, subjectsAdded } },
      tx
    );
    return { lessons: source.length, subjectsAdded, replaced: existing };
  });
}
