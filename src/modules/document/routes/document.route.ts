import express, { Router, type RequestHandler } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { idParams } from "../../../utils/validators.js";
import { AppError } from "../../../utils/AppError.js";
import { MAX_UPLOAD_BYTES } from "../../../utils/fileType.js";
import { updateDocumentSchema, uploadAssignmentDocumentSchema, uploadStudentDocumentSchema, uploadSubmissionDocumentSchema } from "../validators/document.validator.js";
import * as svc from "../services/document.service.js";
import type { DocumentCategory } from "../../../generated/prisma/client.js";

/**
 * The request body IS the file (any Content-Type; the service decides the real type from the
 * bytes). Buffered up to the limit, which is plenty for school paperwork and keeps it simple.
 */
const parseRaw = express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES });
export const rawUpload: RequestHandler = (req, res, next) =>
  parseRaw(req, res, (err?: unknown) => {
    if ((err as { type?: string } | undefined)?.type === "entity.too.large") {
      return next(new AppError("TOO_LARGE", `Files can be up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`, 413));
    }
    next(err);
  });

const file = (req: express.Request) => ({ name: req.query.name as string, bytes: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0) });

// Upload handlers, mounted on the owner's own routes (students, assignments).
export const uploadStudentDocument: RequestHandler[] = [
  authorize("document.create"),
  rawUpload,
  validate(uploadStudentDocumentSchema),
  async (req, res) => {
    const q = req.query as unknown as { category: DocumentCategory; visibleToFamily: boolean };
    send(res, await svc.uploadStudentDocument(req.schoolId!, req.user!.id, req.params.id as string, file(req), q), 201);
  },
];
export const listStudentDocuments: RequestHandler[] = [
  authorize("document.read"),
  validate(idParams),
  async (req, res) => send(res, await svc.listStudentDocuments(req.schoolId!, req.user!.id, req.params.id as string)),
];
export const uploadAssignmentDocument: RequestHandler[] = [
  authorize("assignment.update"),
  rawUpload,
  validate(uploadAssignmentDocumentSchema),
  async (req, res) => send(res, await svc.uploadAssignmentDocument(req.schoolId!, req.user!.id, req.params.id as string, file(req)), 201),
];
export const uploadSubmissionDocument: RequestHandler[] = [
  authorize("assignment.submit"),
  rawUpload,
  validate(uploadSubmissionDocumentSchema),
  async (req, res) =>
    send(res, await svc.uploadSubmissionDocument(req.schoolId!, req.user!.id, req.params.id as string, req.params.assignmentId as string, file(req)), 201),
];

/** /documents: download links and changes. Who may do what depends on the owner (see the service). */
const documentRouter = Router();
documentRouter.use(requireAuth, requireSchool);

// school.read = any member; the service then applies the owner's rule and 404s otherwise.
documentRouter.get("/:id/download", authorize("school.read"), validate(idParams), async (req, res) =>
  send(res, await svc.downloadLink(req.schoolId!, req.user!.id, req.params.id as string)));
documentRouter.patch("/:id", authorize("document.update"), validate(updateDocumentSchema), async (req, res) =>
  send(res, await svc.updateStudentDocument(req.schoolId!, req.params.id as string, req.body)));
documentRouter.delete("/:id", authorize("school.read"), validate(idParams), async (req, res) => {
  await svc.removeDocument(req.schoolId!, req.user!.id, req.params.id as string);
  res.status(204).send();
});

export { documentRouter };
