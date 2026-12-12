/**
 * Exams and results. Admins (grade.publish) set up exams and publish them; teachers enter marks
 * only for the class subjects they are assigned to. Publishing locks marks for good and notifies
 * families through the outbox. Every mark change is audited with its old and new value.
 */
import { AppError } from "../../../utils/AppError.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import { prisma, type Db } from "../../../lib/prisma.js";
import { publish } from "../../../lib/events.js";
import { hasPermission } from "../../../middleware/auth/authorize.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import { assertCanViewStudent, getStudentById } from "../../student/services/student.service.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { bandFor, percentOf, rank, subjectPassed, summarize, type Band } from "./grading.js";
import { renderReportCard } from "./reportCard.pdf.js";
import type {
  AddExamSubjectsInput,
  CreateExamInput,
  GradingScaleInput,
  SaveMarksInput,
  SaveRemarksInput,
  UpdateExamInput,
  UpdateExamSubjectInput,
} from "../validators/exam.validator.js";

// shortcut: repository layer folded in; these queries are exam-specific and used only here.

// ─── Grading scale ───────────────────────────────────────────────────────────

export const getScale = (schoolId: string): Promise<Band[]> =>
  prisma.gradeBand.findMany({ where: { schoolId }, select: { label: true, minPercent: true, remark: true }, orderBy: { minPercent: "desc" } });

/** Replace the whole scale at once (bands only make sense together). */
export async function setScale(schoolId: string, { bands }: GradingScaleInput) {
  await prisma.$transaction(async (tx) => {
    const before = await tx.gradeBand.findMany({ where: { schoolId }, select: { label: true, minPercent: true } });
    await tx.gradeBand.deleteMany({ where: { schoolId } });
    await tx.gradeBand.createMany({ data: bands.map((b) => ({ schoolId, label: b.label, minPercent: b.minPercent, remark: b.remark ?? null })) });
    await recordAudit({ schoolId, action: "grading_scale.update", entityType: "School", entityId: schoolId, oldValues: before, newValues: bands }, tx);
  });
  return getScale(schoolId);
}

// ─── Exams ───────────────────────────────────────────────────────────────────

const subjectInclude = {
  classSubject: {
    select: {
      id: true,
      subject: { select: { id: true, name: true } },
      section: { select: { id: true, name: true, grade: { select: { id: true, name: true, level: true } } } },
      teacher: { select: { id: true, user: { select: { id: true, email: true } } } },
    },
  },
  _count: { select: { marks: true } },
} satisfies Prisma.ExamSubjectInclude;

const mapUnique = (error: unknown): never => {
  if (isPrismaError(error, "P2002")) throw new AppError("CONFLICT", "An exam with this name already exists in that academic year.", 409);
  throw error;
};

async function assertTermInYear(schoolId: string, academicYearId: string, termId: string | null | undefined) {
  if (!termId) return;
  const term = await prisma.term.findFirst({ where: { id: termId, schoolId, academicYearId }, select: { id: true } });
  if (!term) throw new AppError("NOT_FOUND", "Term not found in that academic year.", 404);
}

async function getExamRow(schoolId: string, examId: string, db: Db = prisma) {
  const exam = await db.exam.findFirst({ where: { id: examId, schoolId } });
  if (!exam) throw new AppError("NOT_FOUND", "Exam not found.", 404);
  return exam;
}

const assertDraft = (exam: { publishedAt: Date | null }) => {
  if (exam.publishedAt) throw new AppError("CONFLICT", "This exam is published, so its marks and subjects are locked.", 409);
};

export async function createExam(schoolId: string, data: CreateExamInput) {
  const year = await prisma.academicYear.findFirst({ where: { id: data.academicYearId, schoolId }, select: { id: true } });
  if (!year) throw new AppError("NOT_FOUND", "Academic year not found.", 404);
  await assertTermInYear(schoolId, data.academicYearId, data.termId);
  try {
    return await prisma.$transaction(async (tx) => {
      const exam = await tx.exam.create({ data: { schoolId, academicYearId: data.academicYearId, termId: data.termId ?? null, name: data.name } });
      await recordAudit({ schoolId, action: "exam.create", entityType: "Exam", entityId: exam.id, newValues: data }, tx);
      return exam;
    });
  } catch (error) {
    return mapUnique(error);
  }
}

export function listExams(schoolId: string, q: { academicYearId?: string }) {
  return prisma.exam.findMany({
    where: { schoolId, ...(q.academicYearId && { academicYearId: q.academicYearId }) },
    include: { term: { select: { id: true, name: true } }, academicYear: { select: { id: true, name: true } }, _count: { select: { subjects: true } } },
    orderBy: { createdAt: "desc" },
  });
}

export async function getExam(schoolId: string, examId: string) {
  const exam = await prisma.exam.findFirst({
    where: { id: examId, schoolId },
    include: {
      term: { select: { id: true, name: true } },
      academicYear: { select: { id: true, name: true } },
      subjects: { include: subjectInclude },
    },
  });
  if (!exam) throw new AppError("NOT_FOUND", "Exam not found.", 404);
  // Sort by class (grade level, section) then subject so mark sheets read in timetable order.
  exam.subjects.sort((a, b) => {
    const x = a.classSubject, y = b.classSubject;
    return x.section.grade.level - y.section.grade.level || x.section.name.localeCompare(y.section.name) || x.subject.name.localeCompare(y.subject.name);
  });
  return exam;
}

export async function updateExam(schoolId: string, examId: string, data: UpdateExamInput) {
  const exam = await getExamRow(schoolId, examId);
  assertDraft(exam);
  await assertTermInYear(schoolId, exam.academicYearId, data.termId);
  try {
    await prisma.$transaction(async (tx) => {
      await tx.exam.update({ where: { id: examId, schoolId }, data });
      await recordAudit({ schoolId, action: "exam.update", entityType: "Exam", entityId: examId, oldValues: { name: exam.name, termId: exam.termId }, newValues: data }, tx);
    });
  } catch (error) {
    mapUnique(error);
  }
  return getExam(schoolId, examId);
}

export async function deleteExam(schoolId: string, examId: string) {
  const exam = await getExamRow(schoolId, examId);
  assertDraft(exam); // published results are records; never deleted
  await prisma.$transaction(async (tx) => {
    await tx.exam.delete({ where: { id: examId, schoolId } });
    await recordAudit({ schoolId, action: "exam.delete", entityType: "Exam", entityId: examId, oldValues: { name: exam.name } }, tx);
  });
}

// ─── Exam subjects ───────────────────────────────────────────────────────────

export async function addSubjects(schoolId: string, examId: string, data: AddExamSubjectsInput) {
  const exam = await getExamRow(schoolId, examId);
  assertDraft(exam);
  // Only class subjects of this exam's academic year (sections belong to one year).
  const classSubjects = await prisma.classSubject.findMany({
    where: {
      schoolId,
      section: { academicYearId: exam.academicYearId },
      OR: [
        ...(data.classSubjectIds?.length ? [{ id: { in: data.classSubjectIds } }] : []),
        ...(data.sectionIds?.length ? [{ sectionId: { in: data.sectionIds } }] : []),
      ],
    },
    select: { id: true },
  });
  if (data.classSubjectIds && classSubjects.filter((c) => data.classSubjectIds!.includes(c.id)).length < new Set(data.classSubjectIds).size) {
    throw new AppError("NOT_FOUND", "Some class subjects were not found in this exam's academic year.", 404);
  }
  if (!classSubjects.length) throw new AppError("BAD_REQUEST", "Those sections have no subjects assigned yet.", 400);

  const { count } = await prisma.examSubject.createMany({
    data: classSubjects.map((c) => ({ schoolId, examId, classSubjectId: c.id, maxMarks: data.maxMarks, passMarks: data.passMarks })),
    skipDuplicates: true, // adding a section twice is harmless
  });
  return { added: count, skipped: classSubjects.length - count };
}

async function getExamSubject(schoolId: string, examId: string, examSubjectId: string) {
  const es = await prisma.examSubject.findFirst({
    where: { id: examSubjectId, examId, schoolId },
    include: { exam: { select: { id: true, name: true, publishedAt: true } }, ...subjectInclude },
  });
  if (!es) throw new AppError("NOT_FOUND", "Exam subject not found.", 404);
  return es;
}

export async function updateSubject(schoolId: string, examId: string, examSubjectId: string, data: UpdateExamSubjectInput) {
  const es = await getExamSubject(schoolId, examId, examSubjectId);
  assertDraft(es.exam);
  const maxMarks = data.maxMarks ?? es.maxMarks;
  const passMarks = data.passMarks ?? es.passMarks;
  if (passMarks > maxMarks) throw new AppError("BAD_REQUEST", "Pass marks cannot exceed max marks.", 400);
  const over = await prisma.examMark.count({ where: { examSubjectId, marks: { gt: maxMarks } } });
  if (over) throw new AppError("CONFLICT", `${over} entered mark(s) are above ${maxMarks}; fix them first.`, 409);
  return prisma.examSubject.update({ where: { id: examSubjectId, schoolId }, data: { maxMarks, passMarks }, include: subjectInclude });
}

export async function removeSubject(schoolId: string, examId: string, examSubjectId: string) {
  const es = await getExamSubject(schoolId, examId, examSubjectId);
  assertDraft(es.exam);
  await prisma.examSubject.delete({ where: { id: examSubjectId, schoolId } });
}

// ─── Mark entry ──────────────────────────────────────────────────────────────

/** Admins (grade.publish) any subject; teachers only the class subjects assigned to them. */
async function assertCanEnterMarks(schoolId: string, userId: string, es: { classSubject: { teacher: { user: { id: string } } | null } }) {
  if (es.classSubject.teacher?.user.id === userId) {
    const active = await prisma.teacher.findFirst({ where: { schoolId, userId, isActive: true }, select: { id: true } });
    if (active) return;
  }
  if (await hasPermission(schoolId, userId, "grade.publish")) return;
  throw new AppError("FORBIDDEN", "You can only enter marks for subjects you teach.", 403);
}

/** Active students of the section, plus anyone who already has a mark (e.g. transferred since). */
async function roster(schoolId: string, sectionId: string, examSubjectId: string) {
  const [enrolled, marks] = await Promise.all([
    prisma.enrollment.findMany({
      where: { schoolId, sectionId, status: "ACTIVE" },
      select: { rollNumber: true, student: { select: { id: true, firstName: true, lastName: true, admissionNumber: true } } },
    }),
    prisma.examMark.findMany({
      where: { schoolId, examSubjectId },
      select: { marks: true, remark: true, student: { select: { id: true, firstName: true, lastName: true, admissionNumber: true } } },
    }),
  ]);
  const byId = new Map<string, { id: string; name: string; admissionNumber: string | null; rollNumber: string | null; marks: number | null | undefined; remark: string | null; enrolled: boolean }>();
  for (const e of enrolled) {
    const s = e.student;
    byId.set(s.id, { id: s.id, name: `${s.firstName} ${s.lastName}`, admissionNumber: s.admissionNumber, rollNumber: e.rollNumber, marks: undefined, remark: null, enrolled: true });
  }
  for (const m of marks) {
    const s = m.student;
    const row = byId.get(s.id) ?? { id: s.id, name: `${s.firstName} ${s.lastName}`, admissionNumber: s.admissionNumber, rollNumber: null, marks: undefined, remark: null, enrolled: false };
    byId.set(s.id, { ...row, marks: m.marks, remark: m.remark });
  }
  return [...byId.values()].sort((a, b) => (a.rollNumber ?? "~").localeCompare(b.rollNumber ?? "~", undefined, { numeric: true }) || a.name.localeCompare(b.name));
}

export async function getMarkSheet(schoolId: string, userId: string, examId: string, examSubjectId: string) {
  const es = await getExamSubject(schoolId, examId, examSubjectId);
  await assertCanEnterMarks(schoolId, userId, es);
  const students = await roster(schoolId, es.classSubject.section.id, es.id);
  // `marks` undefined (not entered) becomes absent from JSON; send null-vs-missing explicitly.
  return {
    exam: es.exam,
    subject: { id: es.id, maxMarks: es.maxMarks, passMarks: es.passMarks, classSubject: es.classSubject },
    students: students.map((s) => ({ ...s, marks: s.marks ?? null, entered: s.marks !== undefined })),
  };
}

export async function saveMarks(schoolId: string, userId: string, examId: string, examSubjectId: string, { marks }: SaveMarksInput) {
  const es = await getExamSubject(schoolId, examId, examSubjectId);
  await assertCanEnterMarks(schoolId, userId, es);
  assertDraft(es.exam);

  const over = marks.find((m) => m.marks !== null && m.marks > es.maxMarks);
  if (over) throw new AppError("BAD_REQUEST", `Marks cannot be more than ${es.maxMarks}.`, 400);
  const enrolled = await prisma.enrollment.findMany({
    where: { schoolId, sectionId: es.classSubject.section.id, status: "ACTIVE", studentId: { in: marks.map((m) => m.studentId) } },
    select: { studentId: true },
  });
  if (enrolled.length !== marks.length) throw new AppError("BAD_REQUEST", "Some students are not active in this section.", 400);

  await prisma.$transaction(async (tx) => {
    // Row-lock the exam so a publish can't commit between this re-check and the writes below.
    await tx.$queryRaw`SELECT 1 FROM "Exam" WHERE "id" = ${examId} FOR UPDATE`;
    assertDraft(await getExamRow(schoolId, examId, tx));
    const before = new Map(
      (await tx.examMark.findMany({ where: { examSubjectId, studentId: { in: marks.map((m) => m.studentId) } }, select: { studentId: true, marks: true, remark: true } })).map((m) => [m.studentId, m])
    );
    for (const m of marks) {
      const old = before.get(m.studentId);
      const remark = m.remark ?? null;
      if (old && old.marks === m.marks && old.remark === remark) continue; // unchanged: no write, no audit noise
      await tx.examMark.upsert({
        where: { examSubjectId_studentId: { examSubjectId, studentId: m.studentId } },
        create: { schoolId, examSubjectId, studentId: m.studentId, marks: m.marks, remark },
        update: { marks: m.marks, remark },
      });
      await recordAudit(
        {
          schoolId,
          action: old ? "exam_mark.update" : "exam_mark.create",
          entityType: "ExamMark",
          entityId: `${examSubjectId}:${m.studentId}`,
          ...(old && { oldValues: { marks: old.marks, remark: old.remark } }),
          newValues: { marks: m.marks, remark },
        },
        tx
      );
    }
  });
  return getMarkSheet(schoolId, userId, examId, examSubjectId);
}

// ─── Publishing ──────────────────────────────────────────────────────────────

/** Lock the exam once every active student has a mark (or is marked absent) in every subject. */
export async function publishExam(schoolId: string, examId: string) {
  return prisma.$transaction(async (tx) => {
    const exam = await getExamRow(schoolId, examId, tx);
    assertDraft(exam);
    const subjects = await tx.examSubject.findMany({
      where: { examId, schoolId },
      select: { id: true, classSubject: { select: { sectionId: true, subject: { select: { name: true } }, section: { select: { name: true, grade: { select: { name: true } } } } } } },
    });
    if (!subjects.length) throw new AppError("BAD_REQUEST", "Add subjects to the exam before publishing it.", 400);

    const missing: string[] = [];
    for (const s of subjects) {
      const absentMarks = await tx.enrollment.count({
        where: { schoolId, sectionId: s.classSubject.sectionId, status: "ACTIVE", student: { examMarks: { none: { examSubjectId: s.id } } } },
      });
      if (absentMarks) missing.push(`${s.classSubject.section.grade.name} ${s.classSubject.section.name} ${s.classSubject.subject.name} (${absentMarks})`);
    }
    if (missing.length) {
      throw new AppError("BAD_REQUEST", `Marks are missing for: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""}.`, 400);
    }

    const published = await tx.exam.update({ where: { id: examId, schoolId }, data: { publishedAt: new Date() } });
    await publish(tx, "exam.published", { schoolId, examId });
    await recordAudit({ schoolId, action: "exam.publish", entityType: "Exam", entityId: examId, newValues: { publishedAt: published.publishedAt } }, tx);
    return published;
  });
}

// ─── Class teacher's remarks ─────────────────────────────────────────────────

/** The section's class teacher (an active one) writes remarks and conduct; grade.publish (admins) too. */
async function canWriteRemarks(schoolId: string, userId: string, sectionId: string) {
  const own = await prisma.section.findFirst({ where: { id: sectionId, schoolId, classTeacher: { userId, isActive: true } }, select: { id: true } });
  return !!own || (await hasPermission(schoolId, userId, "grade.publish"));
}

/** Every active student of the section with their remark and conduct grade for this exam. */
export async function getRemarks(schoolId: string, userId: string, examId: string, sectionId: string) {
  const exam = await getExamRow(schoolId, examId);
  const [enrolled, remarks, canEdit] = await Promise.all([
    prisma.enrollment.findMany({
      where: { schoolId, sectionId, status: "ACTIVE", academicYearId: exam.academicYearId },
      select: { rollNumber: true, student: { select: { id: true, firstName: true, lastName: true } } },
    }),
    prisma.examRemark.findMany({ where: { schoolId, examId, student: { enrollments: { some: { sectionId, status: "ACTIVE" } } } }, select: { studentId: true, remark: true, conduct: true } }),
    canWriteRemarks(schoolId, userId, sectionId),
  ]);
  if (!enrolled.length) throw new AppError("NOT_FOUND", "No students in that section for this exam's year.", 404);
  const byStudent = new Map(remarks.map((r) => [r.studentId, r]));
  return {
    exam: { id: exam.id, name: exam.name, publishedAt: exam.publishedAt },
    canEdit: canEdit && !exam.publishedAt,
    students: enrolled
      .map((e) => ({ id: e.student.id, name: `${e.student.firstName} ${e.student.lastName}`, rollNumber: e.rollNumber, remark: byStudent.get(e.student.id)?.remark ?? null, conduct: byStudent.get(e.student.id)?.conduct ?? null }))
      .sort((a, b) => (a.rollNumber ?? "~").localeCompare(b.rollNumber ?? "~", undefined, { numeric: true }) || a.name.localeCompare(b.name)),
  };
}

export async function saveRemarks(schoolId: string, userId: string, examId: string, { sectionId, remarks }: SaveRemarksInput) {
  if (!(await canWriteRemarks(schoolId, userId, sectionId))) throw new AppError("FORBIDDEN", "Only this class's class teacher writes its report-card remarks.", 403);
  return prisma.$transaction(async (tx) => {
    const exam = await getExamRow(schoolId, examId, tx);
    if (exam.publishedAt) throw new AppError("CONFLICT", "This exam is published, so its remarks are locked.", 409);
    const inSection = await tx.enrollment.count({ where: { schoolId, sectionId, status: "ACTIVE", academicYearId: exam.academicYearId, studentId: { in: remarks.map((r) => r.studentId) } } });
    if (inSection !== remarks.length) throw new AppError("BAD_REQUEST", "Some of those students aren't in this class.", 400);
    for (const r of remarks) {
      const data = { remark: r.remark ?? null, conduct: r.conduct ?? null };
      await tx.examRemark.upsert({ where: { examId_studentId: { examId, studentId: r.studentId } }, update: data, create: { schoolId, examId, studentId: r.studentId, ...data } });
    }
    await recordAudit({ schoolId, action: "exam.remarks", entityType: "Exam", entityId: examId, newValues: { sectionId, count: remarks.length } }, tx);
    return { saved: remarks.length };
  });
}

// ─── Results ─────────────────────────────────────────────────────────────────

/** Section result sheet: every student's subject marks, total, percentage, band and rank. */
export async function sectionResults(schoolId: string, examId: string, sectionId: string) {
  const [exam, bands] = await Promise.all([getExamRow(schoolId, examId), getScale(schoolId)]);
  const subjects = await prisma.examSubject.findMany({
    where: { examId, schoolId, classSubject: { sectionId } },
    select: { id: true, maxMarks: true, passMarks: true, classSubject: { select: { subject: { select: { id: true, name: true } } } } },
    orderBy: { classSubject: { subject: { name: "asc" } } },
  });
  const students = new Map<string, { id: string; name: string }>();
  const marks = new Map<string, number | null>(); // `${examSubjectId}:${studentId}`
  for (const s of subjects) {
    for (const r of await roster(schoolId, sectionId, s.id)) {
      if (!students.has(r.id)) students.set(r.id, { id: r.id, name: r.name });
      if (r.marks !== undefined) marks.set(`${s.id}:${r.id}`, r.marks);
    }
  }
  const rows = [...students.values()].map((st) => {
    const scores = subjects.map((s) => {
      const key = `${s.id}:${st.id}`;
      return { examSubjectId: s.id, maxMarks: s.maxMarks, passMarks: s.passMarks, marks: marks.has(key) ? marks.get(key) : undefined };
    });
    const summary = summarize(scores);
    return {
      student: st,
      subjects: scores.map((sc) => ({ examSubjectId: sc.examSubjectId, marks: sc.marks ?? null, entered: sc.marks !== undefined, passed: subjectPassed(sc) })),
      ...summary,
      band: bandFor(summary.percent, bands)?.label ?? null,
    };
  });
  const ranks = rank(rows.map((r) => r.percent));
  return {
    exam: { id: exam.id, name: exam.name, publishedAt: exam.publishedAt },
    subjects: subjects.map((s) => ({ id: s.id, name: s.classSubject.subject.name, maxMarks: s.maxMarks, passMarks: s.passMarks })),
    students: rows.map((r, i) => ({ ...r, rank: ranks[i] })).sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.student.name.localeCompare(b.student.name)),
  };
}

/**
 * A student's report card across exams. Families see published exams only; staff holding
 * grade.list also see drafts (flagged) so they can check before publishing.
 */
export async function studentResults(schoolId: string, userId: string, studentId: string) {
  await assertCanViewStudent(schoolId, userId, studentId);
  const staff = await hasPermission(schoolId, userId, "grade.list");
  const bands = await getScale(schoolId);

  const examSubjects = await prisma.examSubject.findMany({
    where: {
      schoolId,
      ...(!staff && { exam: { publishedAt: { not: null } } }),
      OR: [{ marks: { some: { studentId } } }, { classSubject: { section: { enrollments: { some: { studentId, status: "ACTIVE" } } } } }],
    },
    select: {
      id: true,
      maxMarks: true,
      passMarks: true,
      exam: { select: { id: true, name: true, publishedAt: true, createdAt: true, academicYear: { select: { id: true, name: true } }, term: { select: { name: true } } } },
      classSubject: { select: { sectionId: true, subject: { select: { name: true } } } },
      marks: { where: { studentId }, select: { marks: true, remark: true } },
    },
  });
  const teacherRemarks = new Map(
    (await prisma.examRemark.findMany({ where: { schoolId, studentId, examId: { in: [...new Set(examSubjects.map((e) => e.exam.id))] } }, select: { examId: true, remark: true, conduct: true } })).map((r) => [r.examId, r])
  );

  const byExam = new Map<string, typeof examSubjects>();
  for (const es of examSubjects) byExam.set(es.exam.id, [...(byExam.get(es.exam.id) ?? []), es]);

  const cards = await Promise.all(
    [...byExam.values()].map(async (list) => {
      const scored = list.map((es) => ({ es, score: { maxMarks: es.maxMarks, passMarks: es.passMarks, marks: es.marks[0] ? es.marks[0].marks : undefined } }));
      const { exam, classSubject } = scored[0]!.es; // groups are never empty
      const summary = summarize(scored.map((x) => x.score));
      // Rank among the section's students, from the same sheet the school sees.
      const sheet = summary.complete ? await sectionResults(schoolId, exam.id, classSubject.sectionId) : null;
      return {
        exam,
        subjects: scored
          .map(({ es, score }) => {
            const pct = score.marks === undefined || score.marks === null ? null : percentOf(score.marks, score.maxMarks);
            return {
              name: es.classSubject.subject.name,
              maxMarks: es.maxMarks,
              passMarks: es.passMarks,
              marks: score.marks ?? null,
              entered: score.marks !== undefined,
              remark: es.marks[0]?.remark ?? null,
              percent: pct,
              band: bandFor(pct, bands)?.label ?? null,
              passed: subjectPassed(score),
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name)),
        ...summary,
        band: bandFor(summary.percent, bands)?.label ?? null,
        classTeacherRemark: teacherRemarks.get(exam.id)?.remark ?? null,
        conduct: teacherRemarks.get(exam.id)?.conduct ?? null,
        rank: sheet?.students.find((s) => s.student.id === studentId)?.rank ?? null,
        outOf: sheet?.students.filter((s) => s.rank !== null).length ?? null,
      };
    })
  );
  return cards.sort((a, b) => b.exam.createdAt.getTime() - a.exam.createdAt.getTime());
}

/** One exam's report card as a PDF, under the same visibility rules as studentResults. */
export async function reportCardPdf(schoolId: string, userId: string, studentId: string, examId: string) {
  const card = (await studentResults(schoolId, userId, studentId)).find((c) => c.exam.id === examId);
  if (!card) throw new AppError("NOT_FOUND", "No results for this student in that exam.", 404);
  const [student, school, scale] = await Promise.all([
    getStudentById(schoolId, studentId),
    prisma.school.findUniqueOrThrow({ where: { id: schoolId }, select: { name: true } }),
    getScale(schoolId),
  ]);
  // The class the student sat the exam in: their enrollment in that academic year (active first).
  const inYear = student.enrollments.filter((e) => e.academicYear.id === card.exam.academicYear.id);
  const enrollment = inYear.find((e) => e.status === "ACTIVE") ?? inYear[0];
  const name = `${student.firstName} ${student.lastName}`;

  const pdf = await renderReportCard({
    school: school.name,
    student: {
      name,
      admissionNumber: student.admissionNumber,
      className: enrollment ? `${enrollment.section.grade.name} – ${enrollment.section.name}` : null,
      rollNumber: enrollment?.rollNumber ?? null,
    },
    exam: { name: card.exam.name, term: card.exam.term?.name ?? null, academicYear: card.exam.academicYear.name, publishedAt: card.exam.publishedAt },
    subjects: card.subjects,
    total: card.total,
    max: card.max,
    percent: card.percent,
    band: card.band,
    passed: card.passed,
    rank: card.rank,
    outOf: card.outOf,
    classTeacherRemark: card.classTeacherRemark,
    conduct: card.conduct,
    scale,
  });
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return { pdf, filename: `report-card-${slug(name)}-${slug(card.exam.name)}.pdf` };
}
