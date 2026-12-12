/**
 * Student Repository. Every query takes `schoolId` and filters by it (tenant isolation).
 */
import { prisma, type Db } from "../../../lib/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { pageArgs } from "../../../utils/pagination.js";
import type { ListStudentsQuery, UpdateStudentInput } from "../validators/student.validator.js";

const sectionSummary = {
  select: { id: true, name: true, grade: { select: { id: true, name: true, level: true } } },
} as const;

/** The ACTIVE enrollment (at most one per student per year) for list views. */
const currentEnrollment = {
  enrollments: {
    where: { status: "ACTIVE" },
    orderBy: { enrolledAt: "desc" },
    take: 1,
    select: { id: true, rollNumber: true, academicYearId: true, section: sectionSummary },
  },
} satisfies Prisma.StudentInclude;

export const studentDetailInclude = {
  user: { select: { email: true } }, // the portal login, shown when the record itself has no email
  enrollments: {
    orderBy: { enrolledAt: "desc" },
    select: {
      id: true,
      status: true,
      rollNumber: true,
      enrolledAt: true,
      academicYear: { select: { id: true, name: true } },
      section: sectionSummary,
    },
  },
  guardians: {
    select: {
      relationship: true,
      isPrimary: true,
      isEmergencyContact: true,
      canPickUp: true,
      guardian: { select: { id: true, firstName: true, lastName: true, email: true, phone: true, userId: true } },
    },
    orderBy: { isPrimary: "desc" },
  },
} satisfies Prisma.StudentInclude;

export async function createStudent(
  db: Db,
  schoolId: string,
  data: Omit<Prisma.StudentUncheckedCreateInput, "schoolId">
) {
  return db.student.create({ data: { ...data, schoolId } });
}

export async function findStudentById(schoolId: string, studentId: string, db: Db = prisma) {
  return db.student.findFirst({ where: { id: studentId, schoolId }, include: studentDetailInclude });
}

export async function findStudentByUserId(schoolId: string, userId: string) {
  return prisma.student.findFirst({ where: { schoolId, userId }, include: studentDetailInclude });
}

/** Stable ordering for every sort: the id breaks ties so pages never repeat or skip rows. */
function studentOrder(q: ListStudentsQuery): Prisma.StudentOrderByWithRelationInput[] {
  const o = q.order;
  const primary: Prisma.StudentOrderByWithRelationInput[] =
    // admissionNumber has a numeric ICU collation (migration 20261204090000), so ADM-2 sorts before ADM-10.
    q.sort === "admissionNumber"
      ? [{ admissionNumber: { sort: o, nulls: "last" } }]
      : q.sort === "createdAt"
        ? [{ createdAt: o }]
        : [{ lastName: o }, { firstName: o }];
  return [...primary, { id: "asc" }];
}

export async function listStudents(schoolId: string, q: ListStudentsQuery) {
  const where: Prisma.StudentWhereInput = {
    schoolId,
    ...(q.status && { status: q.status }),
    ...((q.sectionId || q.gradeId || q.academicYearId) && {
      enrollments: {
        some: {
          status: "ACTIVE",
          ...(q.sectionId && { sectionId: q.sectionId }),
          ...(q.gradeId && { section: { gradeId: q.gradeId } }),
          ...(q.academicYearId && { academicYearId: q.academicYearId }),
        },
      },
    }),
    ...(q.search && {
      OR: [
        { firstName: { contains: q.search, mode: "insensitive" } },
        { lastName: { contains: q.search, mode: "insensitive" } },
        { admissionNumber: { contains: q.search, mode: "insensitive" } },
        { email: { contains: q.search, mode: "insensitive" } },
        // A parent calling in: find the child by the guardian's phone or name.
        { guardians: { some: { guardian: { OR: [
          { phone: { contains: q.search.replace(/[\s-]/g, "") } },
          { firstName: { contains: q.search, mode: "insensitive" } },
          { lastName: { contains: q.search, mode: "insensitive" } },
        ] } } } },
      ],
    }),
  };
  const [items, total] = await Promise.all([
    prisma.student.findMany({
      where,
      include: currentEnrollment,
      orderBy: studentOrder(q),
      ...pageArgs(q),
    }),
    prisma.student.count({ where }),
  ]);
  return { items, total };
}

export async function updateStudent(db: Db, schoolId: string, studentId: string, data: UpdateStudentInput) {
  return db.student.update({ where: { id: studentId, schoolId }, data });
}
