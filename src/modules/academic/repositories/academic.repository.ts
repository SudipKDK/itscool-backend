/**
 * Academic Repository: academic years, terms and subjects.
 * Every query, including update/delete, is scoped by `schoolId` (tenant isolation).
 */
import { prisma, serializable } from "../../../lib/prisma.js";
import type { AcademicYear, Subject, Term } from "../../../generated/prisma/client.js";
import type {
  CreateAcademicYearInput,
  UpdateAcademicYearInput,
  CreateTermInput,
  UpdateTermInput,
  CreateSubjectInput,
  UpdateSubjectInput,
} from "../validators/academic.validator.js";

// ─── Academic Years ──────────────────────────────────────────────────────────

/**
 * Creating or updating with isCurrent=true unsets the previous current year. Serializable so two
 * concurrent "set current" calls can't both leave a current year behind.
 */
export async function createAcademicYear(schoolId: string, data: CreateAcademicYearInput): Promise<AcademicYear> {
  return serializable(async (tx) => {
    if (data.isCurrent) {
      await tx.academicYear.updateMany({ where: { schoolId, isCurrent: true }, data: { isCurrent: false } });
    }
    return tx.academicYear.create({ data: { schoolId, ...data } });
  });
}

export async function listAcademicYears(schoolId: string) {
  return prisma.academicYear.findMany({
    where: { schoolId },
    include: { terms: { orderBy: { startDate: "asc" } }, _count: { select: { sections: true, admissions: true } } },
    orderBy: { startDate: "desc" },
  });
}

export async function getAcademicYearById(schoolId: string, id: string) {
  return prisma.academicYear.findFirst({
    where: { id, schoolId },
    include: { terms: { orderBy: { startDate: "asc" } }, _count: { select: { sections: true, admissions: true } } },
  });
}

export async function getCurrentAcademicYear(schoolId: string) {
  return prisma.academicYear.findFirst({ where: { schoolId, isCurrent: true } });
}

export async function updateAcademicYear(schoolId: string, id: string, data: UpdateAcademicYearInput) {
  return serializable(async (tx) => {
    if (data.isCurrent === true) {
      await tx.academicYear.updateMany({
        where: { schoolId, isCurrent: true, NOT: { id } },
        data: { isCurrent: false },
      });
    }
    return tx.academicYear.update({ where: { id, schoolId }, data });
  });
}

export async function deleteAcademicYear(schoolId: string, id: string) {
  return prisma.academicYear.delete({ where: { id, schoolId } });
}

// ─── Terms ───────────────────────────────────────────────────────────────────

export async function createTerm(schoolId: string, academicYearId: string, data: CreateTermInput): Promise<Term> {
  return prisma.term.create({ data: { schoolId, academicYearId, ...data } });
}

export async function listTermsByAcademicYear(schoolId: string, academicYearId: string): Promise<Term[]> {
  return prisma.term.findMany({ where: { schoolId, academicYearId }, orderBy: { startDate: "asc" } });
}

export async function getTerm(schoolId: string, academicYearId: string, id: string): Promise<Term | null> {
  return prisma.term.findFirst({ where: { id, schoolId, academicYearId } });
}

export async function updateTerm(schoolId: string, id: string, data: UpdateTermInput): Promise<Term> {
  return prisma.term.update({ where: { id, schoolId }, data });
}

export async function deleteTerm(schoolId: string, id: string): Promise<Term> {
  return prisma.term.delete({ where: { id, schoolId } });
}

// ─── Subjects ─────────────────────────────────────────────────────────────────

export async function createSubject(schoolId: string, data: CreateSubjectInput): Promise<Subject> {
  return prisma.subject.create({ data: { schoolId, ...data } });
}

export async function listSubjects(schoolId: string): Promise<Subject[]> {
  return prisma.subject.findMany({ where: { schoolId }, orderBy: { name: "asc" } });
}

export async function getSubjectById(schoolId: string, id: string): Promise<Subject | null> {
  return prisma.subject.findFirst({ where: { id, schoolId } });
}

export async function updateSubject(schoolId: string, id: string, data: UpdateSubjectInput): Promise<Subject> {
  return prisma.subject.update({ where: { id, schoolId }, data });
}

export async function deleteSubject(schoolId: string, id: string): Promise<Subject> {
  return prisma.subject.delete({ where: { id, schoolId } });
}
