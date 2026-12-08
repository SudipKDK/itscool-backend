import { Router, type Request } from "express";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { idParams } from "../../../utils/validators.js";
import {
  createGradeSchema,
  updateGradeSchema,
  createRoomSchema,
  updateRoomSchema,
  createPeriodSchema,
  updatePeriodSchema,
  createSectionSchema,
  updateSectionSchema,
  listSectionsSchema,
  addClassSubjectSchema,
  updateClassSubjectSchema,
  classSubjectParamsSchema,
  type ListSectionsQuery,
} from "../validators/classes.validator.js";
import * as svc from "../services/classes.service.js";

/** Mounted under /academic (requireAuth + requireSchool already applied). */
const classesRouter = Router();

const sid = (req: Request) => req.schoolId!;
const p = (req: Request, key = "id") => req.params[key] as string;

// ─── Grades ──────────────────────────────────────────────────────────────────
classesRouter.post("/grades", authorize("classroom.create"), validate(createGradeSchema), async (req, res) =>
  send(res, await svc.createGrade(sid(req), req.body), 201));
classesRouter.get("/grades", authorize("classroom.list"), async (req, res) => send(res, await svc.listGrades(sid(req))));
classesRouter.get("/grades/:id", authorize("classroom.read"), validate(idParams), async (req, res) =>
  send(res, await svc.getGrade(sid(req), p(req))));
classesRouter.patch("/grades/:id", authorize("classroom.update"), validate(updateGradeSchema), async (req, res) =>
  send(res, await svc.updateGrade(sid(req), p(req), req.body)));
classesRouter.delete("/grades/:id", authorize("classroom.delete"), validate(idParams), async (req, res) => {
  await svc.deleteGrade(sid(req), p(req));
  res.status(204).send();
});

// ─── Rooms ───────────────────────────────────────────────────────────────────
classesRouter.post("/rooms", authorize("classroom.create"), validate(createRoomSchema), async (req, res) =>
  send(res, await svc.createRoom(sid(req), req.body), 201));
classesRouter.get("/rooms", authorize("classroom.list"), async (req, res) => send(res, await svc.listRooms(sid(req))));
classesRouter.get("/rooms/:id", authorize("classroom.read"), validate(idParams), async (req, res) =>
  send(res, await svc.getRoom(sid(req), p(req))));
classesRouter.patch("/rooms/:id", authorize("classroom.update"), validate(updateRoomSchema), async (req, res) =>
  send(res, await svc.updateRoom(sid(req), p(req), req.body)));
classesRouter.delete("/rooms/:id", authorize("classroom.delete"), validate(idParams), async (req, res) => {
  await svc.deleteRoom(sid(req), p(req));
  res.status(204).send();
});

// ─── Periods ─────────────────────────────────────────────────────────────────
classesRouter.post("/periods", authorize("timetable.create"), validate(createPeriodSchema), async (req, res) =>
  send(res, await svc.createPeriod(sid(req), req.body), 201));
classesRouter.get("/periods", authorize("timetable.list"), async (req, res) => send(res, await svc.listPeriods(sid(req))));
classesRouter.patch("/periods/:id", authorize("timetable.update"), validate(updatePeriodSchema), async (req, res) =>
  send(res, await svc.updatePeriod(sid(req), p(req), req.body)));
classesRouter.delete("/periods/:id", authorize("timetable.delete"), validate(idParams), async (req, res) => {
  await svc.deletePeriod(sid(req), p(req));
  res.status(204).send();
});

// ─── Sections ────────────────────────────────────────────────────────────────
classesRouter.post("/sections", authorize("classroom.create"), validate(createSectionSchema), async (req, res) =>
  send(res, await svc.createSection(sid(req), req.body), 201));
classesRouter.get("/sections", authorize("classroom.list"), validate(listSectionsSchema), async (req, res) =>
  send(res, await svc.listSections(sid(req), req.query as unknown as ListSectionsQuery)));
classesRouter.get("/sections/:id", authorize("classroom.read"), validate(idParams), async (req, res) =>
  send(res, await svc.getSection(sid(req), p(req))));
classesRouter.patch("/sections/:id", authorize("classroom.update"), validate(updateSectionSchema), async (req, res) =>
  send(res, await svc.updateSection(sid(req), p(req), req.body)));
classesRouter.delete("/sections/:id", authorize("classroom.delete"), validate(idParams), async (req, res) => {
  await svc.deleteSection(sid(req), p(req));
  res.status(204).send();
});

// ─── Class subjects ──────────────────────────────────────────────────────────
classesRouter.post("/sections/:id/subjects", authorize("classroom.update"), validate(addClassSubjectSchema), async (req, res) =>
  send(res, await svc.addClassSubject(sid(req), p(req), req.body), 201));
classesRouter.patch(
  "/sections/:id/subjects/:classSubjectId",
  authorize("classroom.update"),
  validate(updateClassSubjectSchema),
  async (req, res) => send(res, await svc.updateClassSubject(sid(req), p(req), p(req, "classSubjectId"), req.body.teacherId))
);
classesRouter.delete(
  "/sections/:id/subjects/:classSubjectId",
  authorize("classroom.update"),
  validate(classSubjectParamsSchema),
  async (req, res) => {
    await svc.deleteClassSubject(sid(req), p(req), p(req, "classSubjectId"));
    res.status(204).send();
  }
);

export default classesRouter;
