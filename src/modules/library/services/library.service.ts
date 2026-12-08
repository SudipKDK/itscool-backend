/**
 * Library: the catalogue and loans. Copies on the shelf are never stored: they are a book's copies
 * minus its open loans, re-counted inside the serializable transaction that issues one, so two
 * librarians can't lend the last copy twice. Loans are never deleted; returning one dates it.
 */
import { AppError } from "../../../utils/AppError.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import { prisma, serializable, type Db } from "../../../lib/prisma.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { CreateBookInput, IssueInput, UpdateBookInput } from "../validators/library.validator.js";

// shortcut: repository layer folded in; these queries are library-specific.

export const LOAN_DAYS = 14;
const DAY_MS = 86_400_000;
const toDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
const toDay = (d: Date) => d.toISOString().slice(0, 10);
const todayUtc = () => toDate(new Date().toISOString().slice(0, 10));

const isbnTaken = (error: unknown): never => {
  if (isPrismaError(error, "P2002")) throw new AppError("CONFLICT", "A book with this ISBN is already in the catalogue.", 409);
  throw error;
};

async function onLoan(db: Db, bookIds: string[]) {
  const rows = await db.bookLoan.groupBy({ by: ["bookId"], where: { bookId: { in: bookIds }, returnedOn: null }, _count: { _all: true } });
  return new Map(rows.map((r) => [r.bookId, r._count._all]));
}

// ─── Catalogue ───────────────────────────────────────────────────────────────

export async function listBooks(schoolId: string, search?: string) {
  const where: Prisma.BookWhereInput = {
    schoolId,
    ...(search && {
      OR: [{ title: { contains: search, mode: "insensitive" } }, { author: { contains: search, mode: "insensitive" } }, { isbn: { contains: search.replace(/[-\s]/g, "") } }],
    }),
  };
  const books = await prisma.book.findMany({ where, orderBy: [{ title: "asc" }, { id: "asc" }], take: 500 });
  const out = await onLoan(prisma, books.map((b) => b.id));
  return books.map((b) => ({ ...b, onLoan: out.get(b.id) ?? 0, available: b.copies - (out.get(b.id) ?? 0) }));
}

export async function createBook(schoolId: string, data: CreateBookInput) {
  return prisma
    .$transaction(async (tx) => {
      const book = await tx.book.create({ data: { schoolId, title: data.title, author: data.author, isbn: data.isbn ?? null, copies: data.copies } });
      await recordAudit({ schoolId, action: "book.create", entityType: "Book", entityId: book.id, newValues: data }, tx);
      return { ...book, onLoan: 0, available: book.copies };
    })
    .catch(isbnTaken);
}

export async function updateBook(schoolId: string, id: string, data: UpdateBookInput) {
  return serializable(async (tx) => {
    const before = await tx.book.findFirst({ where: { id, schoolId } });
    if (!before) throw new AppError("NOT_FOUND", "Book not found.", 404);
    const out = (await onLoan(tx, [id])).get(id) ?? 0;
    if (data.copies !== undefined && data.copies < out) throw new AppError("CONFLICT", `${out} copies are out on loan; the school can't hold fewer than that.`, 409);
    const book = await tx.book.update({ where: { id, schoolId }, data });
    await recordAudit({ schoolId, action: "book.update", entityType: "Book", entityId: id, oldValues: { title: before.title, author: before.author, isbn: before.isbn, copies: before.copies }, newValues: data }, tx);
    return { ...book, onLoan: out, available: book.copies - out };
  }).catch(isbnTaken);
}

/** Only a book that was never lent can be removed: loan history stays readable. */
export async function deleteBook(schoolId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    const book = await tx.book.findFirst({ where: { id, schoolId }, select: { title: true, _count: { select: { loans: true } } } });
    if (!book) throw new AppError("NOT_FOUND", "Book not found.", 404);
    if (book._count.loans) throw new AppError("CONFLICT", "This book has been lent before, so it stays in the catalogue for the loan history.", 409);
    await tx.book.delete({ where: { id, schoolId } });
    await recordAudit({ schoolId, action: "book.delete", entityType: "Book", entityId: id, oldValues: { title: book.title } }, tx);
  });
}

// ─── Loans ───────────────────────────────────────────────────────────────────

const loanSelect = {
  id: true,
  issuedOn: true,
  dueOn: true,
  returnedOn: true,
  book: { select: { id: true, title: true, author: true } },
  student: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      admissionNumber: true,
      enrollments: { where: { status: "ACTIVE" }, orderBy: { enrolledAt: "desc" }, take: 1, select: { section: { select: { name: true, grade: { select: { name: true } } } } } },
    },
  },
} satisfies Prisma.BookLoanSelect;

type LoanRow = Prisma.BookLoanGetPayload<{ select: typeof loanSelect }>;
const loanView = (l: LoanRow) => {
  const e = l.student.enrollments[0];
  return {
    id: l.id,
    issuedOn: toDay(l.issuedOn),
    dueOn: toDay(l.dueOn),
    returnedOn: l.returnedOn ? toDay(l.returnedOn) : null,
    overdue: !l.returnedOn && l.dueOn < todayUtc(),
    book: l.book,
    student: { id: l.student.id, name: `${l.student.firstName} ${l.student.lastName}`, admissionNumber: l.student.admissionNumber, className: e ? `${e.section.grade.name} – ${e.section.name}` : null },
  };
};

export async function listLoans(schoolId: string, q: { status: "out" | "overdue" | "returned"; studentId?: string }) {
  const where: Prisma.BookLoanWhereInput = {
    schoolId,
    ...(q.studentId && { studentId: q.studentId }),
    ...(q.status === "returned" ? { returnedOn: { not: null } } : { returnedOn: null }),
    ...(q.status === "overdue" && { dueOn: { lt: todayUtc() } }),
  };
  const rows = await prisma.bookLoan.findMany({
    where,
    select: loanSelect,
    orderBy: q.status === "returned" ? [{ returnedOn: "desc" }, { id: "desc" }] : [{ dueOn: "asc" }, { id: "asc" }],
    take: 500,
  });
  return rows.map(loanView);
}

export async function summary(schoolId: string) {
  const [titles, copies, out, overdue, returned] = await Promise.all([
    prisma.book.count({ where: { schoolId } }),
    prisma.book.aggregate({ where: { schoolId }, _sum: { copies: true } }),
    prisma.bookLoan.count({ where: { schoolId, returnedOn: null } }),
    prisma.bookLoan.count({ where: { schoolId, returnedOn: null, dueOn: { lt: todayUtc() } } }),
    prisma.bookLoan.count({ where: { schoolId, returnedOn: { not: null } } }),
  ]);
  return { titles, copies: copies._sum.copies ?? 0, onLoan: out, overdue, returned, loanDays: LOAN_DAYS };
}

/** Lend one copy. Serializable: the shelf count is re-read and can't be raced to below zero. */
export async function issue(schoolId: string, data: IssueInput) {
  const issuedOn = todayUtc();
  const dueOn = data.dueOn ? toDate(data.dueOn) : new Date(issuedOn.getTime() + LOAN_DAYS * DAY_MS);
  if (dueOn < issuedOn) throw new AppError("BAD_REQUEST", "The due date can't be before today.", 400);
  const id = await serializable(async (tx) => {
    const [book, student] = [
      await tx.book.findFirst({ where: { id: data.bookId, schoolId }, select: { title: true, copies: true } }),
      await tx.student.findFirst({ where: { id: data.studentId, schoolId }, select: { status: true } }),
    ];
    if (!book) throw new AppError("NOT_FOUND", "Book not found.", 404);
    if (!student) throw new AppError("NOT_FOUND", "Student not found.", 404);
    if (student.status !== "ACTIVE") throw new AppError("BAD_REQUEST", "Only current students can borrow books.", 400);
    const out = (await onLoan(tx, [data.bookId])).get(data.bookId) ?? 0;
    if (out >= book.copies) throw new AppError("CONFLICT", `Every copy of ${book.title} is out on loan.`, 409);
    const already = await tx.bookLoan.findFirst({ where: { bookId: data.bookId, studentId: data.studentId, returnedOn: null }, select: { id: true } });
    if (already) throw new AppError("CONFLICT", "This student already has a copy of this book.", 409);
    const loan = await tx.bookLoan.create({ data: { schoolId, bookId: data.bookId, studentId: data.studentId, issuedOn, dueOn } });
    await recordAudit({ schoolId, action: "book.issue", entityType: "BookLoan", entityId: loan.id, newValues: { bookId: data.bookId, studentId: data.studentId, dueOn: toDay(dueOn) } }, tx);
    return loan.id;
  });
  return loanView(await prisma.bookLoan.findFirstOrThrow({ where: { id, schoolId }, select: loanSelect }));
}

export async function returnLoan(schoolId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    // Guarded write: a loan returned twice at once is only dated once.
    const { count } = await tx.bookLoan.updateMany({ where: { id, schoolId, returnedOn: null }, data: { returnedOn: todayUtc() } });
    if (!count) {
      const exists = await tx.bookLoan.findFirst({ where: { id, schoolId }, select: { id: true } });
      throw exists ? new AppError("CONFLICT", "This book was already returned.", 409) : new AppError("NOT_FOUND", "Loan not found.", 404);
    }
    await recordAudit({ schoolId, action: "book.return", entityType: "BookLoan", entityId: id }, tx);
  });
  return loanView(await prisma.bookLoan.findFirstOrThrow({ where: { id, schoolId }, select: loanSelect }));
}
