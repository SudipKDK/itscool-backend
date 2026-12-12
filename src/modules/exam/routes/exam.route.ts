import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { requireModule } from "../../../middleware/auth/requireModule.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import {
  addExamSubjectsSchema,
  createExamSchema,
  examSubjectSchema,
  gradingScaleSchema,
  idParams,
  listExamsSchema,
  resultsSchema,
  remarksSchema,
  saveRemarksSchema,
  saveMarksSchema,
  updateExamSchema,
  updateExamSubjectSchema,
} from "../validators/exam.validator.js";
import * as svc from "../services/exam.service.js";

/**
 * grade.publish (admins): scale, exams, subjects, publishing. grade.update (teachers): marks, and
 * the service further limits them to their own class subjects. grade.list: results.
 */
const examRouter = Router();
examRouter.use(requireAuth, requireSchool, requireModule("exams"));

examRouter.get("/grading-scale", authorize("grade.read"), async (req, res) => send(res, await svc.getScale(req.schoolId!)));
examRouter.put("/grading-scale", authorize("grade.publish"), validate(gradingScaleSchema), async (req, res) =>
  send(res, await svc.setScale(req.schoolId!, req.body)));

examRouter.get("/", authorize("grade.list"), validate(listExamsSchema), async (req, res) =>
  send(res, await svc.listExams(req.schoolId!, req.query as { academicYearId?: string })));
examRouter.post("/", authorize("grade.publish"), validate(createExamSchema), async (req, res) =>
  send(res, await svc.createExam(req.schoolId!, req.body), 201));
examRouter.get("/:id", authorize("grade.list"), validate(idParams), async (req, res) =>
  send(res, await svc.getExam(req.schoolId!, req.params.id as string)));
examRouter.patch("/:id", authorize("grade.publish"), validate(updateExamSchema), async (req, res) =>
  send(res, await svc.updateExam(req.schoolId!, req.params.id as string, req.body)));
examRouter.delete("/:id", authorize("grade.publish"), validate(idParams), async (req, res) => {
  await svc.deleteExam(req.schoolId!, req.params.id as string);
  res.status(204).send();
});
examRouter.post("/:id/publish", authorize("grade.publish"), validate(idParams), async (req, res) =>
  send(res, await svc.publishExam(req.schoolId!, req.params.id as string)));
examRouter.get("/:id/results", authorize("grade.list"), validate(resultsSchema), async (req, res) =>
  send(res, await svc.sectionResults(req.schoolId!, req.params.id as string, req.query.sectionId as string)));

// The class teacher's remark and conduct grade per student (printed on report cards).
examRouter.get("/:id/remarks", authorize("grade.list"), validate(remarksSchema), async (req, res) =>
  send(res, await svc.getRemarks(req.schoolId!, req.user!.id, req.params.id as string, req.query.sectionId as string)));
examRouter.put("/:id/remarks", authorize("grade.update"), validate(saveRemarksSchema), async (req, res) =>
  send(res, await svc.saveRemarks(req.schoolId!, req.user!.id, req.params.id as string, req.body)));

examRouter.post("/:id/subjects", authorize("grade.publish"), validate(addExamSubjectsSchema), async (req, res) =>
  send(res, await svc.addSubjects(req.schoolId!, req.params.id as string, req.body), 201));
examRouter.patch("/:id/subjects/:subjectId", authorize("grade.publish"), validate(updateExamSubjectSchema), async (req, res) =>
  send(res, await svc.updateSubject(req.schoolId!, req.params.id as string, req.params.subjectId as string, req.body)));
examRouter.delete("/:id/subjects/:subjectId", authorize("grade.publish"), validate(examSubjectSchema), async (req, res) => {
  await svc.removeSubject(req.schoolId!, req.params.id as string, req.params.subjectId as string);
  res.status(204).send();
});

examRouter.get("/:id/subjects/:subjectId/marks", authorize("grade.read"), validate(examSubjectSchema), async (req, res) =>
  send(res, await svc.getMarkSheet(req.schoolId!, req.user!.id, req.params.id as string, req.params.subjectId as string)));
examRouter.put("/:id/subjects/:subjectId/marks", authorize("grade.update"), validate(saveMarksSchema), async (req, res) =>
  send(res, await svc.saveMarks(req.schoolId!, req.user!.id, req.params.id as string, req.params.subjectId as string, req.body)));

export { examRouter };
