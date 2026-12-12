/**
 * Classes Repository: grade levels, sections, rooms, periods, class subjects.
 * Every query, including update/delete, is scoped by `schoolId`.
 */
import { prisma, type Db } from "../../../lib/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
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
} from "../validators/classes.validator.js";

const teacherSummary = { select: { id: true, employeeId: true, user: { select: { id: true, email: true } } } } as const;

// ─── Grades ──────────────────────────────────────────────────────────────────

export const createGrade = (schoolId: string, data: CreateGradeInput) =>
  prisma.grade.create({ data: { schoolId, ...data } });

export const listGrades = (schoolId: string) =>
  prisma.grade.findMany({ where: { schoolId }, orderBy: { level: "asc" } });

export const getGrade = (schoolId: string, id: string) => prisma.grade.findFirst({ where: { id, schoolId } });

export const updateGrade = (schoolId: string, id: string, data: UpdateGradeInput) =>
  prisma.grade.update({ where: { id, schoolId }, data });

export const deleteGrade = (schoolId: string, id: string) => prisma.grade.delete({ where: { id, schoolId } });

// ─── Rooms ───────────────────────────────────────────────────────────────────

export const createRoom = (schoolId: string, data: CreateRoomInput) =>
  prisma.room.create({ data: { schoolId, ...data } });

export const listRooms = (schoolId: string) => prisma.room.findMany({ where: { schoolId }, orderBy: { name: "asc" } });

export const getRoom = (schoolId: string, id: string) => prisma.room.findFirst({ where: { id, schoolId } });

export const updateRoom = (schoolId: string, id: string, data: UpdateRoomInput) =>
  prisma.room.update({ where: { id, schoolId }, data });

export const deleteRoom = (schoolId: string, id: string) => prisma.room.delete({ where: { id, schoolId } });

// ─── Periods ─────────────────────────────────────────────────────────────────

export const createPeriod = (schoolId: string, data: CreatePeriodInput) =>
  prisma.period.create({ data: { schoolId, ...data } });

export const listPeriods = (schoolId: string) =>
  prisma.period.findMany({ where: { schoolId }, orderBy: { sortOrder: "asc" } });

export const getPeriod = (schoolId: string, id: string) => prisma.period.findFirst({ where: { id, schoolId } });

export const updatePeriod = (schoolId: string, id: string, data: UpdatePeriodInput) =>
  prisma.period.update({ where: { id, schoolId }, data });

export const deletePeriod = (schoolId: string, id: string) => prisma.period.delete({ where: { id, schoolId } });

// ─── Sections ────────────────────────────────────────────────────────────────

const sectionListInclude = {
  grade: { select: { id: true, name: true, level: true } },
  academicYear: { select: { id: true, name: true, isCurrent: true, startDate: true } },
  classTeacher: teacherSummary,
  room: { select: { id: true, name: true } },
  _count: { select: { enrollments: { where: { status: "ACTIVE" } } } },
} satisfies Prisma.SectionInclude;

export const createSection = (schoolId: string, data: CreateSectionInput) =>
  prisma.section.create({ data: { schoolId, ...data }, include: sectionListInclude });

export const listSections = (schoolId: string, q: ListSectionsQuery, extra: Prisma.SectionWhereInput = {}) =>
  prisma.section.findMany({
    where: { schoolId, ...q, ...extra },
    include: sectionListInclude,
    orderBy: [{ grade: { level: "asc" } }, { name: "asc" }],
  });

export const getSection = (schoolId: string, id: string) =>
  prisma.section.findFirst({
    where: { id, schoolId },
    include: {
      ...sectionListInclude,
      classSubjects: {
        include: { subject: { select: { id: true, name: true, code: true } }, teacher: teacherSummary },
        orderBy: { subject: { name: "asc" } },
      },
    },
  });

export const updateSection = (schoolId: string, id: string, data: UpdateSectionInput) =>
  prisma.section.update({ where: { id, schoolId }, data, include: sectionListInclude });

export const deleteSection = (schoolId: string, id: string) => prisma.section.delete({ where: { id, schoolId } });

// ─── Class subjects ──────────────────────────────────────────────────────────

const classSubjectInclude = {
  subject: { select: { id: true, name: true, code: true } },
  teacher: teacherSummary,
} satisfies Prisma.ClassSubjectInclude;

export const addClassSubject = (schoolId: string, sectionId: string, data: { subjectId: string; teacherId?: string | null }) =>
  prisma.classSubject.create({ data: { schoolId, sectionId, ...data }, include: classSubjectInclude });

export const getClassSubject = (schoolId: string, sectionId: string, id: string) =>
  prisma.classSubject.findFirst({ where: { id, schoolId, sectionId } });

export const updateClassSubject = (db: Db, schoolId: string, id: string, teacherId: string | null) =>
  db.classSubject.update({ where: { id, schoolId }, data: { teacherId }, include: classSubjectInclude });

export const deleteClassSubject = (schoolId: string, id: string) =>
  prisma.classSubject.delete({ where: { id, schoolId } });
