import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { requireModule } from "../../../middleware/auth/requireModule.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { idParams } from "../../../utils/validators.js";
import {
  createStudentSchema,
  importStudentsSchema,
  updateStudentSchema,
  listStudentsSchema,
  linkGuardianSchema,
  unlinkGuardianSchema,
  linkStudentUserSchema,
  reportCardPdfSchema,
} from "../validators/student.validator.js";
import { submitSchema } from "../../assignment/validators/assignment.validator.js";
import * as c from "../controllers/student.controller.js";
import * as docs from "../../document/routes/document.route.js";

/**
 * Pipeline: requireAuth → requireSchool → authorize(permission) → validate(schema) → controller
 */
const studentRouter = Router();
studentRouter.use(requireAuth, requireSchool);

studentRouter.post("/", authorize("student.create"), validate(createStudentSchema), c.createStudentHandler);
studentRouter.post("/import", authorize("student.create"), validate(importStudentsSchema), c.importStudentsHandler);
studentRouter.get("/", authorize("student.list"), validate(listStudentsSchema), c.listStudentsHandler);
// Self-scoped, so any member of the school may ask (school.read, like /teachers/me); must precede /:id.
studentRouter.get("/me", authorize("school.read"), c.getMyStudentHandler);
studentRouter.get("/:id", authorize("student.read"), validate(idParams), c.getStudentHandler);
// timetable.read: students and guardians hold it; the service limits them to linked students.
studentRouter.get("/:id/timetable", authorize("timetable.read"), validate(idParams), c.getStudentTimetableHandler);
// grade.read: students and guardians hold it; the service limits them to linked students, published exams.
studentRouter.get("/:id/results", requireModule("exams"), authorize("grade.read"), validate(idParams), c.getStudentResultsHandler);
studentRouter.get("/:id/results/:examId/pdf", requireModule("exams"), authorize("grade.read"), validate(reportCardPdfSchema), c.getReportCardPdfHandler);
// Homework for the portal: read by the student and their guardians; only the student submits.
studentRouter.get("/:id/assignments", requireModule("homework"), authorize("assignment.read"), validate(idParams), c.getStudentAssignmentsHandler);
studentRouter.put("/:id/assignments/:assignmentId/submission", requireModule("homework"), authorize("assignment.submit"), validate(submitSchema), c.submitAssignmentHandler);
// fee.read: guardians hold it; the service limits them to their own children.
studentRouter.get("/:id/finance", requireModule("fees"), authorize("fee.read"), validate(idParams), c.getStudentFinanceHandler);
// Records (certificates, medical...): staff upload; families see only what staff shared.
studentRouter.get("/:id/documents", ...docs.listStudentDocuments);
studentRouter.post("/:id/documents", ...docs.uploadStudentDocument);
studentRouter.post("/:id/assignments/:assignmentId/documents", requireModule("homework"), ...docs.uploadSubmissionDocument);
studentRouter.post("/:id/link-user", authorize("student.update"), validate(linkStudentUserSchema), c.linkStudentUserHandler);
studentRouter.patch("/:id", authorize("student.update"), validate(updateStudentSchema), c.updateStudentHandler);

studentRouter.post("/:id/guardians", authorize("student.update"), validate(linkGuardianSchema), c.linkGuardianHandler);
studentRouter.delete(
  "/:id/guardians/:guardianId",
  authorize("student.update"),
  validate(unlinkGuardianSchema),
  c.unlinkGuardianHandler
);

export { studentRouter };
