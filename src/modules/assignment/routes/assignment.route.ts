import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { requireModule } from "../../../middleware/auth/requireModule.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { idParams } from "../../../utils/validators.js";
import { createAssignmentSchema, gradeSchema, returnSchema, listAssignmentsSchema, updateAssignmentSchema, type ListAssignmentsQuery } from "../validators/assignment.validator.js";
import * as svc from "../services/assignment.service.js";
import { uploadAssignmentDocument } from "../../document/routes/document.route.js";

/** Staff side. The service further limits teachers to the class subjects they teach. */
const assignmentRouter = Router();
assignmentRouter.use(requireAuth, requireSchool, requireModule("homework"));

assignmentRouter.get("/", authorize("assignment.list"), validate(listAssignmentsSchema), async (req, res) =>
  send(res, await svc.listAssignments(req.schoolId!, req.user!.id, req.query as unknown as ListAssignmentsQuery)));
assignmentRouter.post("/", authorize("assignment.create"), validate(createAssignmentSchema), async (req, res) =>
  send(res, await svc.createAssignment(req.schoolId!, req.user!.id, req.body), 201));
assignmentRouter.get("/:id", authorize("assignment.list"), validate(idParams), async (req, res) =>
  send(res, await svc.getAssignment(req.schoolId!, req.user!.id, req.params.id as string)));
assignmentRouter.patch("/:id", authorize("assignment.update"), validate(updateAssignmentSchema), async (req, res) =>
  send(res, await svc.updateAssignment(req.schoolId!, req.user!.id, req.params.id as string, req.body)));
assignmentRouter.delete("/:id", authorize("assignment.delete"), validate(idParams), async (req, res) => {
  await svc.deleteAssignment(req.schoolId!, req.user!.id, req.params.id as string);
  res.status(204).send();
});
assignmentRouter.get("/:id/submissions", authorize("assignment.list"), validate(idParams), async (req, res) =>
  send(res, await svc.listSubmissions(req.schoolId!, req.user!.id, req.params.id as string)));
// Send graded work back for changes (clears the grade).
// After the due date: zero / "Not handed in" for everyone who handed nothing in.
assignmentRouter.post("/:id/submissions/missing", authorize("assignment.update"), validate(idParams), async (req, res) =>
  send(res, await svc.markMissing(req.schoolId!, req.user!.id, req.params.id as string)));
assignmentRouter.post("/:id/submissions/:studentId/return", authorize("assignment.update"), validate(returnSchema), async (req, res) =>
  send(res, await svc.returnSubmission(req.schoolId!, req.user!.id, req.params.id as string, req.params.studentId as string, req.body.note ?? null)));
assignmentRouter.put("/:id/submissions/:studentId/grade", authorize("assignment.update"), validate(gradeSchema), async (req, res) =>
  send(res, await svc.gradeSubmission(req.schoolId!, req.user!.id, req.params.id as string, req.params.studentId as string, req.body)));

// Worksheets and other files for the homework (subject teacher or assignment.manage).
assignmentRouter.post("/:id/documents", ...uploadAssignmentDocument);

export { assignmentRouter };
