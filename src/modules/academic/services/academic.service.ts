import { AppError } from "../../../utils/AppError.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import * as academicRepo from "../repositories/academic.repository.js";
import { prisma } from "../../../lib/prisma.js";
import { auditChange } from "../../audit/services/audit.service.js";
import { assertUniqueIgnoringCase, overlaps } from "../../../utils/unique.js";
import type {
  CreateSubjectInput,
  UpdateSubjectInput,
  CreateAcademicYearInput,
  UpdateAcademicYearInput,
  CreateTermInput,
  UpdateTermInput,
} from "../validators/academic.validator.js";

/** End dates include their day, so compare whole days: a term ending 30 April overlaps one starting 30 April. */
const days = (start: Date, end: Date) => ({ start, end: new Date(end.getTime() + 86_400_000) });

const assertDateOrder = (start: Date, end: Date, message = "Start date must be before end date.") => {
  if (start >= end) throw new AppError("BAD_REQUEST", message, 400);
};

async function withConflict<T>(fn: () => Promise<T>, message: string): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (isPrismaError(error, "P2002")) throw new AppError("CONFLICT", message, 409);
    throw error;
  }
}

// ─── Academic Years ──────────────────────────────────────────────────────────

/** Years can't share days, or attendance and fees would belong to two years at once. Also unique names, any case. */
async function assertYearFits(schoolId: string, start: Date, end: Date, name: string | undefined, exceptId?: string) {
  const others = await prisma.academicYear.findMany({ where: { schoolId, ...(exceptId && { NOT: { id: exceptId } }) }, select: { name: true, startDate: true, endDate: true } });
  const clash = others.find((y) => overlaps(days(start, end), days(y.startDate, y.endDate)));
  if (clash) throw new AppError("BAD_REQUEST", `These dates overlap academic year ${clash.name}.`, 400);
  if (name && others.some((y) => y.name.toLowerCase() === name.toLowerCase())) throw new AppError("CONFLICT", `An academic year named '${name}' already exists.`, 409);
}

export async function createAcademicYear(schoolId: string, data: CreateAcademicYearInput) {
  const [start, end] = [new Date(data.startDate), new Date(data.endDate)];
  assertDateOrder(start, end);
  await assertYearFits(schoolId, start, end, data.name);
  const year = await withConflict(
    () => academicRepo.createAcademicYear(schoolId, data),
    `An academic year named '${data.name}' already exists.`
  );
  await auditChange(schoolId, "academic_year.create", "AcademicYear", year.id, undefined, data);
  return year;
}

export async function listAcademicYears(schoolId: string) {
  return academicRepo.listAcademicYears(schoolId);
}

export async function getAcademicYearById(schoolId: string, id: string) {
  const year = await academicRepo.getAcademicYearById(schoolId, id);
  if (!year) throw new AppError("NOT_FOUND", "Academic year not found.", 404);
  return year;
}

export async function getCurrentAcademicYear(schoolId: string) {
  const year = await academicRepo.getCurrentAcademicYear(schoolId);
  if (!year) throw new AppError("NOT_FOUND", "No current academic year is set.", 404);
  return year;
}

export async function updateAcademicYear(schoolId: string, id: string, data: UpdateAcademicYearInput) {
  const existing = await getAcademicYearById(schoolId, id);
  // Validate the resulting range, not just the fields sent.
  const start = data.startDate ?? existing.startDate;
  const end = data.endDate ?? existing.endDate;
  assertDateOrder(start, end);
  const outside = existing.terms.find((t) => t.startDate < start || t.endDate > end);
  if (outside) {
    throw new AppError("BAD_REQUEST", `Term '${outside.name}' would fall outside the new academic year dates.`, 400);
  }
  await assertYearFits(schoolId, start, end, data.name, id);
  const year = await withConflict(
    () => academicRepo.updateAcademicYear(schoolId, id, data),
    `An academic year named '${data.name}' already exists.`
  );
  await auditChange(schoolId, "academic_year.update", "AcademicYear", id, { name: existing.name, startDate: existing.startDate, endDate: existing.endDate, isCurrent: existing.isCurrent }, data);
  return year;
}

export async function setCurrentAcademicYear(schoolId: string, id: string) {
  const existing = await getAcademicYearById(schoolId, id);
  const year = await academicRepo.updateAcademicYear(schoolId, id, { isCurrent: true });
  await auditChange(schoolId, "academic_year.set_current", "AcademicYear", id, undefined, { name: existing.name });
  return year;
}

export async function deleteAcademicYear(schoolId: string, id: string) {
  const year = await getAcademicYearById(schoolId, id);
  if (year._count.sections > 0) {
    throw new AppError("CONFLICT", "Cannot delete an academic year that has sections.", 409);
  }
  if (year._count.admissions > 0) {
    throw new AppError("CONFLICT", "Cannot delete an academic year that has admissions.", 409);
  }
  await academicRepo.deleteAcademicYear(schoolId, id);
  await auditChange(schoolId, "academic_year.delete", "AcademicYear", id, { name: year.name, startDate: year.startDate, endDate: year.endDate });
}

// ─── Terms ───────────────────────────────────────────────────────────────────

const assertTermInYear = (start: Date, end: Date, year: { startDate: Date; endDate: Date }) => {
  assertDateOrder(start, end, "Term start date must be before end date.");
  if (start < year.startDate || end > year.endDate) {
    throw new AppError("BAD_REQUEST", "Term dates must fall within the academic year timeframe.", 400);
  }
};

/** Terms of a year can't overlap or share a name (any case). */
function assertTermFits(year: { terms: { id: string; name: string; startDate: Date; endDate: Date }[] }, start: Date, end: Date, name: string | undefined, exceptId?: string) {
  const others = year.terms.filter((t) => t.id !== exceptId);
  const clash = others.find((t) => overlaps(days(start, end), days(t.startDate, t.endDate)));
  if (clash) throw new AppError("BAD_REQUEST", `These dates overlap term '${clash.name}'.`, 400);
  if (name && others.some((t) => t.name.toLowerCase() === name.toLowerCase())) throw new AppError("CONFLICT", `A term named '${name}' already exists in this academic year.`, 409);
}

export async function createTerm(schoolId: string, yearId: string, data: CreateTermInput) {
  const year = await getAcademicYearById(schoolId, yearId);
  const [start, end] = [new Date(data.startDate), new Date(data.endDate)];
  assertTermInYear(start, end, year);
  assertTermFits(year, start, end, data.name);
  const term = await withConflict(
    () => academicRepo.createTerm(schoolId, yearId, data),
    `A term named '${data.name}' already exists in this academic year.`
  );
  await auditChange(schoolId, "term.create", "Term", term.id, undefined, { ...data, academicYear: year.name });
  return term;
}

export async function listTerms(schoolId: string, yearId: string) {
  await getAcademicYearById(schoolId, yearId);
  return academicRepo.listTermsByAcademicYear(schoolId, yearId);
}

async function getTerm(schoolId: string, yearId: string, termId: string) {
  const term = await academicRepo.getTerm(schoolId, yearId, termId);
  if (!term) throw new AppError("NOT_FOUND", "Term not found.", 404);
  return term;
}

export async function updateTerm(schoolId: string, yearId: string, termId: string, data: UpdateTermInput) {
  const [year, term] = await Promise.all([
    getAcademicYearById(schoolId, yearId),
    getTerm(schoolId, yearId, termId),
  ]);
  const [start, end] = [data.startDate ?? term.startDate, data.endDate ?? term.endDate];
  assertTermInYear(start, end, year);
  assertTermFits(year, start, end, data.name, termId);
  const updated = await withConflict(
    () => academicRepo.updateTerm(schoolId, termId, data),
    `A term named '${data.name}' already exists in this academic year.`
  );
  await auditChange(schoolId, "term.update", "Term", termId, { name: term.name, startDate: term.startDate, endDate: term.endDate }, data);
  return updated;
}

export async function deleteTerm(schoolId: string, yearId: string, termId: string) {
  const term = await getTerm(schoolId, yearId, termId);
  await academicRepo.deleteTerm(schoolId, termId);
  await auditChange(schoolId, "term.delete", "Term", termId, { name: term.name, startDate: term.startDate, endDate: term.endDate });
}

// ─── Subjects ─────────────────────────────────────────────────────────────────

const subjectConflict = (d: { name?: string; code?: string | null }) =>
  `A subject with name '${d.name ?? ""}' or code '${d.code ?? ""}' already exists.`;

/** Name and code are unique in any case ("mathematics" clashes with "Mathematics"). */
async function assertSubjectUnique(schoolId: string, d: { name?: string; code?: string | null }, exceptId?: string) {
  const find = (field: "name" | "code") => (match: { equals: string; mode: "insensitive" }) =>
    prisma.subject.findFirst({ where: { schoolId, [field]: match, ...(exceptId && { NOT: { id: exceptId } }) }, select: { id: true } });
  await assertUniqueIgnoringCase(find("name"), d.name, `A subject named '${d.name}' already exists.`);
  await assertUniqueIgnoringCase(find("code"), d.code, `A subject with code '${d.code}' already exists.`);
}

export async function createSubject(schoolId: string, data: CreateSubjectInput) {
  await assertSubjectUnique(schoolId, data);
  const subject = await withConflict(() => academicRepo.createSubject(schoolId, data), subjectConflict(data));
  await auditChange(schoolId, "subject.create", "Subject", subject.id, undefined, data);
  return subject;
}

export async function listSubjects(schoolId: string) {
  return academicRepo.listSubjects(schoolId);
}

export async function getSubjectById(schoolId: string, id: string) {
  const subject = await academicRepo.getSubjectById(schoolId, id);
  if (!subject) throw new AppError("NOT_FOUND", "Subject not found.", 404);
  return subject;
}

export async function updateSubject(schoolId: string, id: string, data: UpdateSubjectInput) {
  const before = await getSubjectById(schoolId, id);
  await assertSubjectUnique(schoolId, data, id);
  const subject = await withConflict(() => academicRepo.updateSubject(schoolId, id, data), subjectConflict(data));
  await auditChange(schoolId, "subject.update", "Subject", id, { name: before.name, code: before.code }, data);
  return subject;
}

export async function deleteSubject(schoolId: string, id: string) {
  const before = await getSubjectById(schoolId, id);
  try {
    await academicRepo.deleteSubject(schoolId, id);
  } catch (error) {
    if (isPrismaError(error, "P2003")) {
      throw new AppError("CONFLICT", "This subject is assigned to sections; remove it from them first.", 409);
    }
    throw error;
  }
  await auditChange(schoolId, "subject.delete", "Subject", id, { name: before.name, code: before.code });
}
