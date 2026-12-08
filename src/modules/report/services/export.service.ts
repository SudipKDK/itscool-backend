/**
 * CSV exports. Each dataset is an async generator that pages through the database in batches, so
 * an export streams to the client with flat memory however large the school. Money is exported in
 * rupees (two decimals) because that is what spreadsheet users expect; the ledger stays in paisa.
 */
import { AppError } from "../../../utils/AppError.js";
import { prisma } from "../../../lib/prisma.js";
import { invoiceSummaries } from "../../finance/services/finance.service.js";
import { sectionResults } from "../../exam/services/exam.service.js";

const BATCH = 500;
const rupees = (paisa: number) => Math.round(paisa) / 100;
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : "");
type Row = (string | number | boolean | null | undefined | Date)[];
export type Dataset = { filename: string; header: string[]; rows: AsyncGenerator<Row> };

/** Cursor pagination by id: stable under concurrent inserts, no growing OFFSET cost. */
async function* paged<T extends { id: string }>(fetch: (cursor: string | undefined) => Promise<T[]>): AsyncGenerator<T> {
  let cursor: string | undefined;
  for (;;) {
    const batch = await fetch(cursor);
    yield* batch;
    if (batch.length < BATCH) return;
    cursor = batch[batch.length - 1]!.id;
  }
}
const page = (cursor: string | undefined) => ({ take: BATCH, orderBy: { id: "asc" as const }, ...(cursor && { skip: 1, cursor: { id: cursor } }) });

export async function studentsDataset(schoolId: string, academicYearId?: string): Promise<Dataset> {
  const year = academicYearId ?? (await prisma.academicYear.findFirst({ where: { schoolId, isCurrent: true }, select: { id: true } }))?.id;
  async function* rows() {
    for await (const s of paged((cursor) =>
      prisma.student.findMany({
        where: { schoolId },
        select: {
          id: true,
          admissionNumber: true,
          firstName: true,
          lastName: true,
          status: true,
          gender: true,
          dateOfBirth: true,
          email: true,
          // No academic year yet: match no enrollment ("-" is never an id) rather than an arbitrary one.
          enrollments: { where: { academicYearId: year ?? "-" }, orderBy: [{ status: "asc" }, { enrolledAt: "desc" }], take: 1, select: { rollNumber: true, status: true, section: { select: { name: true, grade: { select: { name: true } } } } } },
          guardians: { orderBy: { isPrimary: "desc" }, take: 1, select: { relationship: true, guardian: { select: { firstName: true, lastName: true, phone: true, email: true } } } },
        },
        ...page(cursor),
      })
    )) {
      const e = s.enrollments[0];
      const g = s.guardians[0];
      yield [
        s.admissionNumber, s.firstName, s.lastName, s.status, s.gender, day(s.dateOfBirth), s.email,
        e ? `${e.section.grade.name} – ${e.section.name}` : "", e?.rollNumber, e?.status,
        g ? `${g.guardian.firstName} ${g.guardian.lastName}` : "", g?.relationship, g?.guardian.phone, g?.guardian.email,
      ];
    }
  }
  return {
    filename: "students",
    header: ["Admission no.", "First name", "Last name", "Status", "Gender", "Date of birth", "Email", "Class", "Roll no.", "Enrollment status", "Primary guardian", "Relationship", "Guardian phone", "Guardian email"],
    rows: rows(),
  };
}

/** One row per student per submitted register in the range. */
export async function attendanceDataset(schoolId: string, from: string, to: string, sectionId?: string): Promise<Dataset> {
  async function* rows() {
    for await (const r of paged((cursor) =>
      prisma.attendanceRecord.findMany({
        where: {
          schoolId,
          session: { submittedAt: { not: null }, date: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) }, ...(sectionId && { sectionId }) },
        },
        select: {
          id: true,
          status: true,
          remark: true,
          session: { select: { date: true, section: { select: { name: true, grade: { select: { name: true } } } } } },
          student: { select: { admissionNumber: true, firstName: true, lastName: true } },
        },
        ...page(cursor),
      })
    )) {
      yield [day(r.session.date), `${r.session.section.grade.name} – ${r.session.section.name}`, r.student.admissionNumber, `${r.student.firstName} ${r.student.lastName}`, r.status, r.remark];
    }
  }
  return { filename: `attendance-${from}-to-${to}`, header: ["Date", "Class", "Admission no.", "Student", "Status", "Remark"], rows: rows() };
}

/** Long format: one row per student per subject, plus their overall result. */
export async function examResultsDataset(schoolId: string, examId: string): Promise<Dataset> {
  const exam = await prisma.exam.findFirst({ where: { id: examId, schoolId }, select: { name: true, subjects: { select: { classSubject: { select: { sectionId: true } } } } } });
  if (!exam) throw new AppError("NOT_FOUND", "Exam not found.", 404);
  const sectionIds = [...new Set(exam.subjects.map((s) => s.classSubject.sectionId))];
  const sections = new Map((await prisma.section.findMany({ where: { id: { in: sectionIds } }, select: { id: true, name: true, grade: { select: { name: true } } } })).map((s) => [s.id, `${s.grade.name} – ${s.name}`]));
  async function* rows() {
    for (const sectionId of sectionIds) {
      const sheet = await sectionResults(schoolId, examId, sectionId); // one section at a time keeps memory bounded
      for (const st of sheet.students) {
        for (const [i, subj] of sheet.subjects.entries()) {
          const m = st.subjects[i]!;
          yield [sections.get(sectionId), st.student.name, subj.name, subj.maxMarks, subj.passMarks, !m.entered ? "" : m.marks === null ? "ABSENT" : m.marks, m.passed === null ? "" : m.passed ? "PASS" : "FAIL", st.total, st.percent, st.band, st.rank];
        }
      }
    }
  }
  const slug = exam.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return { filename: `exam-${slug}`, header: ["Class", "Student", "Subject", "Max", "Pass mark", "Marks", "Subject result", "Total", "Percent", "Grade", "Rank"], rows: rows() };
}

export async function invoicesDataset(schoolId: string, academicYearId: string): Promise<Dataset> {
  async function* rows() {
    // Balances come from the ledger, a batch at a time: every invoice of the year, however many.
    for await (const i of invoiceSummaries({ schoolId, academicYearId })) {
      yield [i.number, day(i.issuedAt), day(i.dueDate), i.student.admissionNumber, i.student.name, i.student.className, i.title, rupees(i.totalDue), rupees(i.netPaid), rupees(i.balance), i.status];
    }
  }
  return { filename: "invoices", header: ["Invoice", "Issued", "Due", "Admission no.", "Student", "Class", "Title", "Total due (Rs)", "Paid (Rs)", "Balance (Rs)", "Status"], rows: rows() };
}

export async function paymentsDataset(schoolId: string, from: string, to: string): Promise<Dataset> {
  async function* rows() {
    for await (const p of paged((cursor) =>
      prisma.payment.findMany({
        where: { schoolId, receivedAt: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) } },
        select: {
          id: true,
          receiptNumber: true,
          receivedAt: true,
          method: true,
          reference: true,
          amount: true,
          refunds: { select: { amount: true } },
          invoice: { select: { number: true, student: { select: { admissionNumber: true, firstName: true, lastName: true } } } },
        },
        ...page(cursor),
      })
    )) {
      const refunded = p.refunds.reduce((s, r) => s + r.amount, 0);
      yield [p.receiptNumber, day(p.receivedAt), p.method, p.reference, rupees(p.amount), rupees(refunded), rupees(p.amount - refunded), p.invoice.number, p.invoice.student.admissionNumber, `${p.invoice.student.firstName} ${p.invoice.student.lastName}`];
    }
  }
  return {
    filename: `payments-${from}-to-${to}`,
    header: ["Receipt", "Date", "Method", "Reference", "Amount (Rs)", "Refunded (Rs)", "Net (Rs)", "Invoice", "Admission no.", "Student"],
    rows: rows(),
  };
}

