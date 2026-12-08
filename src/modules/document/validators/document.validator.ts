import { z } from "zod";
import { id } from "../../../utils/validators.js";

export const DOCUMENT_CATEGORIES = ["BIRTH_CERTIFICATE", "TRANSFER_CERTIFICATE", "ID_PROOF", "MEDICAL", "PHOTO", "CERTIFICATE", "OTHER"] as const;

/** The original filename travels in the query string; the body is the raw file. */
const filename = z.string().trim().min(1, "Give the file name").max(255);
const bool = z.enum(["true", "false"]).transform((v) => v === "true");

export const uploadStudentDocumentSchema = z.object({
  params: z.object({ id: id("student ID") }),
  query: z.object({ name: filename, category: z.enum(DOCUMENT_CATEGORIES).default("OTHER"), visibleToFamily: bool.default(false) }),
});

export const uploadAssignmentDocumentSchema = z.object({ params: z.object({ id: id("assignment ID") }), query: z.object({ name: filename }) });

export const uploadSubmissionDocumentSchema = z.object({
  params: z.object({ id: id("student ID"), assignmentId: id("assignment ID") }),
  query: z.object({ name: filename }),
});

export const updateDocumentSchema = z.object({
  params: z.object({ id: id("document ID") }),
  body: z.object({ category: z.enum(DOCUMENT_CATEGORIES).optional(), visibleToFamily: z.boolean().optional() }),
});
