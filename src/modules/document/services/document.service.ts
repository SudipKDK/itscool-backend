/**
 * Documents: verified uploads to private storage, and per-owner access rules.
 *
 *  owner          upload / change / remove                     download
 *  student record staff (document.create/update/delete)        staff (document.list); the student and
 *                                                              guardians only if visibleToFamily
 *  assignment     the subject's teacher or assignment.manage   those, plus students of that class
 *                                                              and their guardians
 *  submission     the student themself, until graded           the student, guardians, the teacher
 *
 * Every check runs on each request; signed links live 60 seconds, so revoked access lapses fast.
 */
import { createHash, randomUUID } from "node:crypto";
import { AppError } from "../../../utils/AppError.js";
import { detectFileType, safeFilename, ALLOWED_UPLOADS } from "../../../utils/fileType.js";
import { prisma } from "../../../lib/prisma.js";
import { deleteObject, putObject, signedDownloadUrl } from "../../../lib/storage.js";
import { hasPermission } from "../../../middleware/auth/authorize.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import { assertCanViewStudent, isLinkedToStudent } from "../../student/services/student.service.js";
import { assertCanManage } from "../../assignment/services/assignment.service.js";
import type { DocumentCategory, Prisma } from "../../../generated/prisma/client.js";
import { documentSelect } from "../documentSelect.js";

const MAX_SUBMISSION_FILES = 5;
const MAX_ASSIGNMENT_FILES = 10;

type Owner = { studentId: string } | { assignmentId: string } | { submissionId: string };
type Upload = { name: string; bytes: Buffer };

// ─── Access ──────────────────────────────────────────────────────────────────

type DocRow = Prisma.DocumentGetPayload<{
  include: { assignment: { select: { classSubjectId: true; classSubject: { select: { sectionId: true } } } }; submission: { select: { studentId: true; gradedAt: true; assignment: { select: { classSubjectId: true } }; student: { select: { userId: true } } } } };
}>;

async function getDoc(schoolId: string, id: string): Promise<DocRow> {
  const doc = await prisma.document.findFirst({
    where: { id, schoolId, deletedAt: null },
    include: {
      assignment: { select: { classSubjectId: true, classSubject: { select: { sectionId: true } } } },
      submission: { select: { studentId: true, gradedAt: true, assignment: { select: { classSubjectId: true } }, student: { select: { userId: true } } } },
    },
  });
  if (!doc) throw new AppError("NOT_FOUND", "Document not found.", 404);
  return doc;
}

const notFound = () => new AppError("NOT_FOUND", "Document not found.", 404); // 404, not 403: don't reveal it exists

/** Is the user a student of this section (current year), or a guardian of one? */
async function isFamilyOfSection(schoolId: string, userId: string, sectionId: string) {
  const s = await prisma.student.findFirst({
    where: {
      schoolId,
      enrollments: { some: { sectionId, status: "ACTIVE", academicYear: { isCurrent: true } } },
      OR: [{ userId }, { guardians: { some: { guardian: { userId } } } }],
    },
    select: { id: true },
  });
  return !!s;
}

async function canManage(schoolId: string, userId: string, classSubjectId: string) {
  return assertCanManage(schoolId, userId, classSubjectId).then(() => true, () => false);
}

async function assertCanRead(schoolId: string, userId: string, doc: DocRow) {
  if (doc.studentId) {
    if (await hasPermission(schoolId, userId, "document.list")) return;
    if (doc.visibleToFamily && (await isLinkedToStudent(schoolId, userId, doc.studentId))) return;
    throw notFound();
  }
  if (doc.assignment) {
    if (await canManage(schoolId, userId, doc.assignment.classSubjectId)) return;
    if (await isFamilyOfSection(schoolId, userId, doc.assignment.classSubject.sectionId)) return;
    throw notFound();
  }
  if (doc.submission) {
    if (await isLinkedToStudent(schoolId, userId, doc.submission.studentId)) return;
    if (await canManage(schoolId, userId, doc.submission.assignment.classSubjectId)) return;
    throw notFound();
  }
  throw notFound();
}

async function assertCanRemove(schoolId: string, userId: string, doc: DocRow) {
  if (doc.studentId) {
    if (await hasPermission(schoolId, userId, "document.delete")) return;
  } else if (doc.assignment) {
    if (await canManage(schoolId, userId, doc.assignment.classSubjectId)) return;
  } else if (doc.submission) {
    if (doc.submission.student.userId === userId) {
      if (doc.submission.gradedAt) throw new AppError("CONFLICT", "This work has been graded, so its files can't be changed.", 409);
      return;
    }
  }
  throw new AppError("FORBIDDEN", "You can't remove this file.", 403);
}

// ─── Upload ──────────────────────────────────────────────────────────────────

/** Verify, store, then record; if the record can't be written the stored object is removed again. */
async function store(schoolId: string, userId: string, owner: Owner, file: Upload, meta: { category?: DocumentCategory; visibleToFamily?: boolean } = {}) {
  if (!file.bytes.length) throw new AppError("BAD_REQUEST", "The file is empty.", 400);
  const kind = detectFileType(file.bytes, file.name);
  if (!kind) throw new AppError("UNSUPPORTED_FILE", `Only ${ALLOWED_UPLOADS} files can be uploaded.`, 415);

  const key = `schools/${schoolId}/${randomUUID()}`;
  await putObject(key, file.bytes, kind.contentType);
  try {
    return await prisma.$transaction(async (tx) => {
      if ("submissionId" in owner) {
        // Lock the submission so grading can't slip in between the graded check and this insert.
        const open = await tx.$queryRaw<unknown[]>`SELECT 1 FROM "AssignmentSubmission" WHERE "id" = ${owner.submissionId} AND "gradedAt" IS NULL FOR UPDATE`;
        if (!open.length) throw new AppError("CONFLICT", "This work has been graded, so it can't be changed.", 409);
      }
      const doc = await tx.document.create({
        data: {
          schoolId,
          key,
          name: safeFilename(file.name, kind),
          contentType: kind.contentType,
          size: file.bytes.length,
          sha256: createHash("sha256").update(file.bytes).digest("hex"),
          uploadedById: userId,
          category: meta.category ?? null,
          visibleToFamily: meta.visibleToFamily ?? false,
          ...owner,
        },
        select: documentSelect,
      });
      await recordAudit({ schoolId, action: "document.upload", entityType: "Document", entityId: doc.id, newValues: { ...owner, name: doc.name, size: doc.size, contentType: doc.contentType } }, tx);
      return doc;
    });
  } catch (error) {
    await deleteObject(key).catch(() => undefined); // best effort: an orphan object is harmless, just wasted space
    throw error;
  }
}

export async function uploadStudentDocument(schoolId: string, userId: string, studentId: string, file: Upload, meta: { category: DocumentCategory; visibleToFamily: boolean }) {
  const student = await prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true } });
  if (!student) throw new AppError("NOT_FOUND", "Student not found", 404);
  return store(schoolId, userId, { studentId }, file, meta);
}

export async function uploadAssignmentDocument(schoolId: string, userId: string, assignmentId: string, file: Upload) {
  const a = await prisma.assignment.findFirst({ where: { id: assignmentId, schoolId }, select: { classSubjectId: true } });
  if (!a) throw new AppError("NOT_FOUND", "Assignment not found.", 404);
  await assertCanManage(schoolId, userId, a.classSubjectId);
  if ((await prisma.document.count({ where: { assignmentId, deletedAt: null } })) >= MAX_ASSIGNMENT_FILES) {
    throw new AppError("BAD_REQUEST", `Homework can have at most ${MAX_ASSIGNMENT_FILES} files.`, 400);
  }
  return store(schoolId, userId, { assignmentId }, file);
}

/** The student attaches files to their own (already handed-in, ungraded) submission. */
export async function uploadSubmissionDocument(schoolId: string, userId: string, studentId: string, assignmentId: string, file: Upload) {
  const sub = await prisma.assignmentSubmission.findFirst({
    where: { schoolId, assignmentId, studentId },
    select: { id: true, gradedAt: true },
  });
  const student = await prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { userId: true } });
  if (!student) throw new AppError("NOT_FOUND", "Student not found", 404);
  if (student.userId !== userId) throw new AppError("FORBIDDEN", "Only the student can hand in their own work.", 403);
  if (!sub) throw new AppError("BAD_REQUEST", "Hand in your answer first, then attach files.", 400);
  if (sub.gradedAt) throw new AppError("CONFLICT", "This work has been graded, so it can't be changed.", 409);
  if ((await prisma.document.count({ where: { submissionId: sub.id, deletedAt: null } })) >= MAX_SUBMISSION_FILES) {
    throw new AppError("BAD_REQUEST", `You can attach at most ${MAX_SUBMISSION_FILES} files.`, 400);
  }
  return store(schoolId, userId, { submissionId: sub.id }, file);
}

// ─── Read / change ───────────────────────────────────────────────────────────

/** Staff see every record; the student and guardians only those shared with the family. */
export async function listStudentDocuments(schoolId: string, userId: string, studentId: string) {
  await assertCanViewStudent(schoolId, userId, studentId);
  const staff = await hasPermission(schoolId, userId, "document.list");
  return prisma.document.findMany({
    where: { schoolId, studentId, deletedAt: null, ...(!staff && { visibleToFamily: true }) },
    select: documentSelect,
    orderBy: { createdAt: "desc" },
  });
}

export async function downloadLink(schoolId: string, userId: string, id: string) {
  const doc = await getDoc(schoolId, id);
  await assertCanRead(schoolId, userId, doc);
  return { url: await signedDownloadUrl(doc.key, doc.name, doc.contentType), name: doc.name, contentType: doc.contentType, size: doc.size, expiresIn: 60 };
}

export async function updateStudentDocument(schoolId: string, id: string, data: { category?: DocumentCategory; visibleToFamily?: boolean }) {
  const doc = await getDoc(schoolId, id);
  if (!doc.studentId) throw new AppError("BAD_REQUEST", "Only student records have a category and sharing setting.", 400);
  return prisma.$transaction(async (tx) => {
    const updated = await tx.document.update({ where: { id, schoolId }, data, select: documentSelect });
    await recordAudit({ schoolId, action: "document.update", entityType: "Document", entityId: id, oldValues: { category: doc.category, visibleToFamily: doc.visibleToFamily }, newValues: data }, tx);
    return updated;
  });
}

/** Soft delete: access stops immediately; the record and stored bytes are kept for the audit trail. */
export async function removeDocument(schoolId: string, userId: string, id: string) {
  const doc = await getDoc(schoolId, id);
  await assertCanRemove(schoolId, userId, doc);
  await prisma.$transaction(async (tx) => {
    if (doc.submissionId) {
      // Same lock as upload: grading can't commit between the graded check above and this delete.
      const open = await tx.$queryRaw<unknown[]>`SELECT 1 FROM "AssignmentSubmission" WHERE "id" = ${doc.submissionId} AND "gradedAt" IS NULL FOR UPDATE`;
      if (!open.length) throw new AppError("CONFLICT", "This work has been graded, so its files can't be changed.", 409);
    }
    await tx.document.update({ where: { id, schoolId }, data: { deletedAt: new Date() } });
    await recordAudit({ schoolId, action: "document.remove", entityType: "Document", entityId: id, oldValues: { name: doc.name } }, tx);
  });
}
