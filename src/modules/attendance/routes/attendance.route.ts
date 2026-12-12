import { Router, type Request } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import {
  getRegisterSchema,
  markRegisterSchema,
  correctRecordSchema,
  dayQuerySchema,
  sectionReportSchema,
  studentReportSchema,
  createAbsenceSchema,
  listAbsenceSchema,
  decideAbsenceSchema,
} from "../validators/attendance.validator.js";
import * as svc from "../services/attendance.service.js";
import * as absence from "../services/absence.service.js";

const attendanceRouter = Router();
attendanceRouter.use(requireAuth, requireSchool);

const p = (req: Request, k: string) => req.params[k] as string;
const q = (req: Request, k: string) => (req.query as Record<string, string>)[k]!;

// Absence requests: families ask, the class teacher (or an admin) answers. The service scopes who sees what.
attendanceRouter.get("/absence-requests", authorize("attendance.read"), validate(listAbsenceSchema), async (req, res) =>
  send(res, await absence.listRequests(req.schoolId!, req.user!.id, q(req, "status") as "PENDING" | undefined)));
attendanceRouter.post("/absence-requests", authorize("attendance.read"), validate(createAbsenceSchema), async (req, res) =>
  send(res, await absence.createRequest(req.schoolId!, req.user!.id, req.body), 201));
attendanceRouter.post("/absence-requests/:id/decision", authorize("attendance.update"), validate(decideAbsenceSchema), async (req, res) =>
  send(res, await absence.decideRequest(req.schoolId!, req.user!.id, p(req, "id"), req.body)));

// Register for one section and day: GET (roster + marks), PUT (save draft / submit)
attendanceRouter.get("/sections/:sectionId/:date", authorize("attendance.read"), validate(getRegisterSchema), async (req, res) =>
  send(res, await svc.getRegister(req.schoolId!, req.user!.id, p(req, "sectionId"), p(req, "date"))));

attendanceRouter.put("/sections/:sectionId/:date", authorize("attendance.create"), validate(markRegisterSchema), async (req, res) =>
  send(res, await svc.markRegister(req.schoolId!, req.user!.id, p(req, "sectionId"), p(req, "date"), req.body)));

// Correction of a submitted register (reason required, audited)
attendanceRouter.patch(
  "/sections/:sectionId/:date/students/:studentId",
  authorize("attendance.update"),
  validate(correctRecordSchema),
  async (req, res) =>
    send(res, await svc.correctRecord(req.schoolId!, req.user!.id, p(req, "sectionId"), p(req, "date"), p(req, "studentId"), req.body))
);

// Reports
attendanceRouter.get("/reports/daily", authorize("attendance.report"), validate(dayQuerySchema), async (req, res) =>
  send(res, await svc.dailySummary(req.schoolId!, q(req, "date"))));

attendanceRouter.get("/reports/absentees", authorize("attendance.report"), validate(dayQuerySchema), async (req, res) =>
  send(res, await svc.absentees(req.schoolId!, q(req, "date"))));

attendanceRouter.get("/reports/sections/:sectionId", authorize("attendance.list"), validate(sectionReportSchema), async (req, res) =>
  send(res, await svc.sectionReport(req.schoolId!, req.user!.id, p(req, "sectionId"), q(req, "from"), q(req, "to"))));

attendanceRouter.get("/reports/students/:studentId", authorize("attendance.read"), validate(studentReportSchema), async (req, res) =>
  send(res, await svc.studentReport(req.schoolId!, req.user!.id, p(req, "studentId"), q(req, "from"), q(req, "to"))));

export { attendanceRouter };
