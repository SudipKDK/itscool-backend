import { AppError } from "../../../utils/AppError.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import * as academicRepo from "../repositories/academic.repository.js";
import type {
  CreateSubjectInput,
  UpdateSubjectInput,
  CreateAcademicYearInput,
  UpdateAcademicYearInput,
  CreateTermInput,
  UpdateTermInput,
} from "../validators/academic.validator.js";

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

export async function createAcademicYear(schoolId: string, data: CreateAcademicYearInput) {
  assertDateOrder(new Date(data.startDate), new Date(data.endDate));
  return withConflict(
    () => academicRepo.createAcademicYear(schoolId, data),
    `An academic year named '${data.name}' already exists.`
  );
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
  return withConflict(
    () => academicRepo.updateAcademicYear(schoolId, id, data),
    `An academic year named '${data.name}' already exists.`
  );
}

export async function setCurrentAcademicYear(schoolId: string, id: string) {
  await getAcademicYearById(schoolId, id);
  return academicRepo.updateAcademicYear(schoolId, id, { isCurrent: true });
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
}

// ─── Terms ───────────────────────────────────────────────────────────────────

const assertTermInYear = (start: Date, end: Date, year: { startDate: Date; endDate: Date }) => {
  assertDateOrder(start, end, "Term start date must be before end date.");
  if (start < year.startDate || end > year.endDate) {
    throw new AppError("BAD_REQUEST", "Term dates must fall within the academic year timeframe.", 400);
  }
};

export async function createTerm(schoolId: string, yearId: string, data: CreateTermInput) {
  const year = await getAcademicYearById(schoolId, yearId);
  assertTermInYear(new Date(data.startDate), new Date(data.endDate), year);
  return withConflict(
    () => academicRepo.createTerm(schoolId, yearId, data),
    `A term named '${data.name}' already exists in this academic year.`
  );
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
  assertTermInYear(data.startDate ?? term.startDate, data.endDate ?? term.endDate, year);
  return withConflict(
    () => academicRepo.updateTerm(schoolId, termId, data),
    `A term named '${data.name}' already exists in this academic year.`
  );
}

export async function deleteTerm(schoolId: string, yearId: string, termId: string) {
  await getTerm(schoolId, yearId, termId);
  await academicRepo.deleteTerm(schoolId, termId);
}

// ─── Subjects ─────────────────────────────────────────────────────────────────

const subjectConflict = (d: { name?: string; code?: string | null }) =>
  `A subject with name '${d.name ?? ""}' or code '${d.code ?? ""}' already exists.`;

export async function createSubject(schoolId: string, data: CreateSubjectInput) {
  return withConflict(() => academicRepo.createSubject(schoolId, data), subjectConflict(data));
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
  await getSubjectById(schoolId, id);
  return withConflict(() => academicRepo.updateSubject(schoolId, id, data), subjectConflict(data));
}

export async function deleteSubject(schoolId: string, id: string) {
  await getSubjectById(schoolId, id);
  try {
    await academicRepo.deleteSubject(schoolId, id);
  } catch (error) {
    if (isPrismaError(error, "P2003")) {
      throw new AppError("CONFLICT", "This subject is assigned to sections; remove it from them first.", 409);
    }
    throw error;
  }
}
