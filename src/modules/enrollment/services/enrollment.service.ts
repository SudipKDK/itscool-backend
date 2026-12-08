import { AppError } from "../../../utils/AppError.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import { pageArgs, pageMeta } from "../../../utils/pagination.js";
import { serializable, prisma, type Db } from "../../../lib/prisma.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type {
  EnrollmentInput,
  CreateEnrollmentInput,
  UpdateEnrollmentInput,
  ListEnrollmentsQuery,
  PromoteInput,
} from "../validators/enrollment.validator.js";

// shortcut: repository layer folded in; enrollment queries are only used by this service.

const enrollmentInclude = {
  student: { select: { id: true, firstName: true, lastName: true, admissionNumber: true, status: true } },
  section: { select: { id: true, name: true, grade: { select: { id: true, name: true, level: true } } } },
  academicYear: { select: { id: true, name: true } },
} satisfies Prisma.EnrollmentInclude;

async function getSection(db: Db, schoolId: string, sectionId: string) {
  const section = await db.section.findFirst({
    where: { id: sectionId, schoolId },
    select: { id: true, academicYearId: true, capacity: true, academicYear: { select: { startDate: true } } },
  });
  if (!section) throw new AppError("NOT_FOUND", "Section not found.", 404);
  return section;
}

async function assertCapacity(db: Db, section: { id: string; capacity: number | null }, adding = 1) {
  if (section.capacity == null) return;
  const active = await db.enrollment.count({ where: { sectionId: section.id, status: "ACTIVE" } });
  if (active + adding > section.capacity) {
    throw new AppError("CONFLICT", `Section is full (capacity ${section.capacity}).`, 409);
  }
}

function mapUnique(error: unknown): never {
  if (isPrismaError(error, "P2002")) {
    if (String((error as Error).message).includes("rollNumber")) {
      throw new AppError("CONFLICT", "That roll number is already taken in this section.", 409);
    }
    throw new AppError("CONFLICT", "Student is already enrolled for this academic year.", 409);
  }
  throw error;
}

/**
 * Enroll a student into a section (academic year is taken from the section). Runs inside
 * the caller's transaction so student admission can create student + enrollment atomically.
 */
export async function enrollInTx(db: Db, schoolId: string, studentId: string, data: EnrollmentInput) {
  const student = await db.student.findFirst({ where: { id: studentId, schoolId }, select: { status: true } });
  if (!student) throw new AppError("NOT_FOUND", "Student not found.", 404);
  if (student.status !== "ACTIVE") throw new AppError("BAD_REQUEST", "Only active students can be enrolled.", 400);

  const section = await getSection(db, schoolId, data.sectionId);
  // One ACTIVE enrollment at a time, as updateEnrollment enforces (same year: the unique index says so).
  const other = await db.enrollment.findFirst({
    where: { schoolId, studentId, status: "ACTIVE", academicYearId: { not: section.academicYearId } },
    select: { id: true },
  });
  if (other) throw new AppError("CONFLICT", "Student already has an active enrollment in another academic year. End it first, or use promotion.", 409);
  await assertCapacity(db, section);

  const enrollment = await db.enrollment.create({
    data: {
      schoolId,
      studentId,
      sectionId: section.id,
      academicYearId: section.academicYearId,
      rollNumber: data.rollNumber ?? null,
    },
    include: enrollmentInclude,
  });
  await recordAudit(
    { schoolId, action: "enrollment.create", entityType: "Enrollment", entityId: enrollment.id, newValues: data },
    db
  );
  return enrollment;
}

export async function createEnrollment(schoolId: string, data: CreateEnrollmentInput) {
  try {
    return await serializable((tx) => enrollInTx(tx, schoolId, data.studentId, data));
  } catch (error) {
    mapUnique(error);
  }
}

export async function listEnrollments(schoolId: string, q: ListEnrollmentsQuery) {
  const where: Prisma.EnrollmentWhereInput = {
    schoolId,
    ...(q.sectionId && { sectionId: q.sectionId }),
    ...(q.academicYearId && { academicYearId: q.academicYearId }),
    ...(q.studentId && { studentId: q.studentId }),
    ...(q.status && { status: q.status }),
  };
  const [items, total] = await Promise.all([
    prisma.enrollment.findMany({
      where,
      include: enrollmentInclude,
      orderBy: [{ rollNumber: "asc" }, { student: { lastName: "asc" } }],
      ...pageArgs(q),
    }),
    prisma.enrollment.count({ where }),
  ]);
  return { items, meta: pageMeta(total, q) };
}

export async function getEnrollment(schoolId: string, id: string) {
  const enrollment = await prisma.enrollment.findFirst({ where: { id, schoolId }, include: enrollmentInclude });
  if (!enrollment) throw new AppError("NOT_FOUND", "Enrollment not found.", 404);
  return enrollment;
}

export async function updateEnrollment(schoolId: string, id: string, data: UpdateEnrollmentInput) {
  try {
    return await serializable(async (tx) => {
      const before = await tx.enrollment.findFirst({ where: { id, schoolId } });
      if (!before) throw new AppError("NOT_FOUND", "Enrollment not found.", 404);

      if (data.status === "ACTIVE" && before.status !== "ACTIVE") {
        const student = await tx.student.findFirst({ where: { id: before.studentId, schoolId }, select: { status: true } });
        if (student?.status !== "ACTIVE") throw new AppError("BAD_REQUEST", "Only active students can be enrolled.", 400);
        const other = await tx.enrollment.findFirst({
          where: { schoolId, studentId: before.studentId, status: "ACTIVE", id: { not: id } },
          select: { id: true },
        });
        if (other) throw new AppError("CONFLICT", "Student already has an active enrollment.", 409);
      }

      const movingSection = data.sectionId && data.sectionId !== before.sectionId;
      if (movingSection) {
        const target = await getSection(tx, schoolId, data.sectionId!);
        if (target.academicYearId !== before.academicYearId) {
          throw new AppError("BAD_REQUEST", "Transfers must stay within the same academic year; use promotion instead.", 400);
        }
        if ((data.status ?? before.status) === "ACTIVE") await assertCapacity(tx, target);
      } else if (data.status === "ACTIVE" && before.status !== "ACTIVE") {
        await assertCapacity(tx, await getSection(tx, schoolId, before.sectionId));
      }

      const updated = await tx.enrollment.update({ where: { id, schoolId }, data, include: enrollmentInclude });
      await recordAudit(
        {
          schoolId,
          action: "enrollment.update",
          entityType: "Enrollment",
          entityId: id,
          oldValues: { sectionId: before.sectionId, rollNumber: before.rollNumber, status: before.status },
          newValues: data,
        },
        tx
      );
      return updated;
    });
  } catch (error) {
    mapUnique(error);
  }
}

/**
 * End-of-year promotion: closes each student's enrollment in the source section with the
 * given outcome and opens an ACTIVE one in the target section (a later academic year).
 */
export async function promote(schoolId: string, data: PromoteInput) {
  try {
    return await serializable(async (tx) => {
      // Sequential: a transaction owns one connection, which must not run queries concurrently.
      const from = await getSection(tx, schoolId, data.fromSectionId);
      const to = await getSection(tx, schoolId, data.toSectionId);
      if (to.academicYear.startDate <= from.academicYear.startDate) {
        throw new AppError("BAD_REQUEST", "Target section must belong to a later academic year.", 400);
      }

      const sources = await tx.enrollment.findMany({
        where: {
          schoolId,
          sectionId: from.id,
          status: "ACTIVE",
          student: { status: "ACTIVE" },
          ...(data.studentIds && { studentId: { in: data.studentIds } }),
        },
        select: { id: true, studentId: true },
      });
      if (data.studentIds && sources.length !== new Set(data.studentIds).size) {
        throw new AppError("BAD_REQUEST", "Some students are not actively enrolled in the source section.", 400);
      }
      if (sources.length === 0) return { moved: 0 };

      await assertCapacity(tx, to, sources.length);
      await tx.enrollment.updateMany({
        where: { id: { in: sources.map((s) => s.id) } },
        data: { status: data.outcome },
      });
      await tx.enrollment.createMany({
        data: sources.map((s) => ({
          schoolId,
          studentId: s.studentId,
          sectionId: to.id,
          academicYearId: to.academicYearId,
        })),
      });
      await recordAudit(
        {
          schoolId,
          action: "enrollment.promote",
          entityType: "Section",
          entityId: from.id,
          newValues: { toSectionId: to.id, outcome: data.outcome, studentIds: sources.map((s) => s.studentId) },
        },
        tx
      );
      return { moved: sources.length };
    });
  } catch (error) {
    mapUnique(error);
  }
}
