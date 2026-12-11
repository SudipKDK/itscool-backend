import { prisma, type Db } from "../../../lib/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { pageArgs } from "../../../utils/pagination.js";
import type { ListTeachersQuery, UpdateTeacherInput } from "../validators/teacher.validator.js";

const teacherInclude = { user: { select: { id: true, email: true } } } satisfies Prisma.TeacherInclude;

const teacherDetailInclude = {
  ...teacherInclude,
  sections: { select: { id: true, name: true, grade: { select: { name: true } }, academicYearId: true } },
  classSubjects: {
    select: {
      id: true,
      subject: { select: { id: true, name: true } },
      section: { select: { id: true, name: true, grade: { select: { name: true } }, academicYearId: true } },
    },
  },
} satisfies Prisma.TeacherInclude;

export async function createTeacherProfile(
  db: Db,
  schoolId: string,
  data: { userId: string; employeeId?: string | null; designation?: string | null; joinedAt?: Date }
) {
  return db.teacher.create({ data: { schoolId, ...data }, include: teacherInclude });
}

export async function listTeachers(schoolId: string, q: ListTeachersQuery) {
  const where: Prisma.TeacherWhereInput = {
    schoolId,
    ...(q.isActive !== undefined && { isActive: q.isActive }),
    ...(q.search && {
      OR: [
        { user: { email: { contains: q.search, mode: "insensitive" } } },
        { employeeId: { contains: q.search, mode: "insensitive" } },
        { designation: { contains: q.search, mode: "insensitive" } },
        { firstName: { contains: q.search, mode: "insensitive" } },
        { lastName: { contains: q.search, mode: "insensitive" } },
      ],
    }),
  };
  const [items, total] = await Promise.all([
    prisma.teacher.findMany({ where, include: teacherInclude, orderBy: { createdAt: "desc" }, ...pageArgs(q) }),
    prisma.teacher.count({ where }),
  ]);
  return { items, total };
}

export async function getTeacherById(schoolId: string, teacherId: string) {
  return prisma.teacher.findFirst({ where: { id: teacherId, schoolId }, include: teacherDetailInclude });
}

export async function getTeacherByUserId(schoolId: string, userId: string) {
  return prisma.teacher.findFirst({ where: { userId, schoolId }, include: teacherDetailInclude });
}

export async function updateTeacher(db: Db, schoolId: string, teacherId: string, data: UpdateTeacherInput) {
  return db.teacher.update({ where: { id: teacherId, schoolId }, data, include: teacherInclude });
}
