import { AppError } from "../../../utils/AppError.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import { assertInSchool } from "../../../utils/tenant.js";
import { prisma, serializable } from "../../../lib/prisma.js";
import * as repo from "../repositories/classes.repository.js";
import { assertTeacherFreeForClassSubject } from "../../timetable/services/timetable.service.js";
import type {
  CreateGradeInput,
  UpdateGradeInput,
  CreateRoomInput,
  UpdateRoomInput,
  CreatePeriodInput,
  UpdatePeriodInput,
  CreateSectionInput,
  UpdateSectionInput,
  ListSectionsQuery,
  AddClassSubjectInput,
} from "../validators/classes.validator.js";

/** Map unique (P2002) and in-use (P2003) DB errors to readable 409s. */
async function guarded<T>(fn: () => Promise<T>, messages: { conflict?: string; inUse?: string }): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (messages.conflict && isPrismaError(error, "P2002")) throw new AppError("CONFLICT", messages.conflict, 409);
    if (messages.inUse && isPrismaError(error, "P2003")) throw new AppError("CONFLICT", messages.inUse, 409);
    throw error;
  }
}

const found = <T>(value: T | null, label: string): T => {
  if (!value) throw new AppError("NOT_FOUND", `${label} not found.`, 404);
  return value;
};

export async function assertActiveTeacher(schoolId: string, teacherId: string): Promise<void> {
  const t = await prisma.teacher.findFirst({ where: { id: teacherId, schoolId }, select: { isActive: true } });
  if (!t) throw new AppError("NOT_FOUND", "Teacher not found.", 404);
  if (!t.isActive) throw new AppError("BAD_REQUEST", "Teacher is inactive.", 400);
}

// ─── Grades ──────────────────────────────────────────────────────────────────

const GRADE_CONFLICT = "A grade with this name or level already exists.";

export const createGrade = (schoolId: string, data: CreateGradeInput) =>
  guarded(() => repo.createGrade(schoolId, data), { conflict: GRADE_CONFLICT });

export const listGrades = (schoolId: string) => repo.listGrades(schoolId);

export const getGrade = async (schoolId: string, id: string) => found(await repo.getGrade(schoolId, id), "Grade");

export async function updateGrade(schoolId: string, id: string, data: UpdateGradeInput) {
  await getGrade(schoolId, id);
  return guarded(() => repo.updateGrade(schoolId, id, data), { conflict: GRADE_CONFLICT });
}

export async function deleteGrade(schoolId: string, id: string) {
  await getGrade(schoolId, id);
  if (await prisma.admission.count({ where: { schoolId, gradeId: id } }))
    throw new AppError("CONFLICT", "This grade has admissions; move or delete them first.", 409);
  await guarded(() => repo.deleteGrade(schoolId, id), { inUse: "This grade has sections; delete them first." });
}

// ─── Rooms ───────────────────────────────────────────────────────────────────

const ROOM_CONFLICT = "A room with this name already exists.";

export const createRoom = (schoolId: string, data: CreateRoomInput) =>
  guarded(() => repo.createRoom(schoolId, data), { conflict: ROOM_CONFLICT });

export const listRooms = (schoolId: string) => repo.listRooms(schoolId);

export const getRoom = async (schoolId: string, id: string) => found(await repo.getRoom(schoolId, id), "Room");

export async function updateRoom(schoolId: string, id: string, data: UpdateRoomInput) {
  await getRoom(schoolId, id);
  return guarded(() => repo.updateRoom(schoolId, id, data), { conflict: ROOM_CONFLICT });
}

export async function deleteRoom(schoolId: string, id: string) {
  await getRoom(schoolId, id);
  await repo.deleteRoom(schoolId, id); // sections/timetable entries keep working with roomId = null
}

// ─── Periods ─────────────────────────────────────────────────────────────────

const PERIOD_CONFLICT = "A period with this name or sort order already exists.";

export const createPeriod = (schoolId: string, data: CreatePeriodInput) =>
  guarded(() => repo.createPeriod(schoolId, data), { conflict: PERIOD_CONFLICT });

export const listPeriods = (schoolId: string) => repo.listPeriods(schoolId);

export const getPeriod = async (schoolId: string, id: string) => found(await repo.getPeriod(schoolId, id), "Period");

export async function updatePeriod(schoolId: string, id: string, data: UpdatePeriodInput) {
  const existing = await getPeriod(schoolId, id);
  if ((data.startTime ?? existing.startTime) >= (data.endTime ?? existing.endTime)) {
    throw new AppError("BAD_REQUEST", "Start time must be before end time.", 400);
  }
  // Entries copy the period's times when booked; changing them underneath would desync the timetable.
  const changesSchedule =
    (data.startTime !== undefined && data.startTime !== existing.startTime) ||
    (data.endTime !== undefined && data.endTime !== existing.endTime) ||
    (data.isBreak === true && !existing.isBreak);
  if (changesSchedule) {
    const booked = await prisma.timetablePeriod.count({ where: { schoolId, periodId: id } });
    if (booked > 0) {
      throw new AppError("CONFLICT", `${booked} timetable entries use this period; move or delete them first.`, 409);
    }
  }
  return guarded(() => repo.updatePeriod(schoolId, id, data), { conflict: PERIOD_CONFLICT });
}

export async function deletePeriod(schoolId: string, id: string) {
  await getPeriod(schoolId, id);
  await repo.deletePeriod(schoolId, id);
}

// ─── Sections ────────────────────────────────────────────────────────────────

const SECTION_CONFLICT = "A section with this name already exists for this grade and academic year.";

async function assertSectionRefs(schoolId: string, data: Partial<CreateSectionInput>) {
  await Promise.all([
    data.gradeId && assertInSchool(prisma.grade, schoolId, data.gradeId, "Grade"),
    data.academicYearId && assertInSchool(prisma.academicYear, schoolId, data.academicYearId, "Academic year"),
    data.roomId && assertInSchool(prisma.room, schoolId, data.roomId, "Room"),
    data.classTeacherId && assertActiveTeacher(schoolId, data.classTeacherId),
  ]);
}

export async function createSection(schoolId: string, data: CreateSectionInput) {
  await assertSectionRefs(schoolId, data);
  return guarded(() => repo.createSection(schoolId, data), { conflict: SECTION_CONFLICT });
}

export const listSections = (schoolId: string, q: ListSectionsQuery) => repo.listSections(schoolId, q);

/** Sections a teacher is class teacher of, or teaches a subject in. */
export const listTeacherSections = (schoolId: string, teacherId: string, q: ListSectionsQuery) =>
  repo.listSections(schoolId, q, {
    OR: [{ classTeacherId: teacherId }, { classSubjects: { some: { teacherId } } }],
  });

export const getSection = async (schoolId: string, id: string) => found(await repo.getSection(schoolId, id), "Section");

export async function updateSection(schoolId: string, id: string, data: UpdateSectionInput) {
  await Promise.all([getSection(schoolId, id), assertSectionRefs(schoolId, data)]);
  if (data.capacity != null) {
    const active = await prisma.enrollment.count({ where: { sectionId: id, schoolId, status: "ACTIVE" } });
    if (active > data.capacity) {
      throw new AppError("CONFLICT", `Section already has ${active} active students; capacity cannot be lower.`, 409);
    }
  }
  return guarded(() => repo.updateSection(schoolId, id, data), { conflict: SECTION_CONFLICT });
}

export async function deleteSection(schoolId: string, id: string) {
  await getSection(schoolId, id);
  await guarded(() => repo.deleteSection(schoolId, id), {
    inUse: "This section has enrollments or attendance history and cannot be deleted.",
  });
}

// ─── Class subjects ──────────────────────────────────────────────────────────

export async function addClassSubject(schoolId: string, sectionId: string, data: AddClassSubjectInput) {
  await Promise.all([
    getSection(schoolId, sectionId),
    assertInSchool(prisma.subject, schoolId, data.subjectId, "Subject"),
    data.teacherId && assertActiveTeacher(schoolId, data.teacherId),
  ]);
  return guarded(() => repo.addClassSubject(schoolId, sectionId, data), {
    conflict: "This subject is already assigned to this section.",
  });
}

export async function updateClassSubject(schoolId: string, sectionId: string, id: string, teacherId: string | null) {
  found(await repo.getClassSubject(schoolId, sectionId, id), "Class subject");
  if (!teacherId) return repo.updateClassSubject(prisma, schoolId, id, null);
  await assertActiveTeacher(schoolId, teacherId);
  // Same serializable transaction as timetable booking, so a concurrent booking can't slip in.
  return serializable(async (tx) => {
    await assertTeacherFreeForClassSubject(tx, schoolId, id, teacherId);
    return repo.updateClassSubject(tx, schoolId, id, teacherId);
  });
}

export async function deleteClassSubject(schoolId: string, sectionId: string, id: string) {
  found(await repo.getClassSubject(schoolId, sectionId, id), "Class subject");
  await repo.deleteClassSubject(schoolId, id);
}
