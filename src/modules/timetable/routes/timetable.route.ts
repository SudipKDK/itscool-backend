import { Router } from "express";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { idParams } from "../../../utils/validators.js";
import {
  createEntrySchema,
  updateEntrySchema,
  listEntriesSchema,
  myTimetableSchema,
  cloneSchema,
  type ListEntriesQuery,
  type DayOfWeekValue,
} from "../validators/timetable.validator.js";
import * as svc from "../services/timetable.service.js";

/** Mounted under /academic/timetable (requireAuth + requireSchool already applied). */
const timetableRouter = Router();

// GET /academic/timetable?sectionId=...|teacherId=...|roomId=...&dayOfWeek=MONDAY
timetableRouter.get("/", authorize("timetable.list"), validate(listEntriesSchema), async (req, res) =>
  send(res, await svc.listEntries(req.schoolId!, req.query as unknown as ListEntriesQuery)));

// GET /academic/timetable/me?dayOfWeek=MONDAY  (teacher's own schedule)
timetableRouter.get("/me", authorize("timetable.read"), validate(myTimetableSchema), async (req, res) => {
  const { dayOfWeek } = req.query as { dayOfWeek?: DayOfWeekValue };
  send(res, await svc.listMyEntries(req.schoolId!, req.user!.id, dayOfWeek));
});

timetableRouter.post("/", authorize("timetable.create"), validate(createEntrySchema), async (req, res) =>
  send(res, await svc.createEntry(req.schoolId!, req.body), 201));

// Before "/:id" routes. Creating lessons in the target is what this needs permission for.
timetableRouter.post("/clone", authorize("timetable.create"), validate(cloneSchema), async (req, res) =>
  send(res, await svc.cloneTimetable(req.schoolId!, req.body), 201));
timetableRouter.put("/:id", authorize("timetable.update"), validate(updateEntrySchema), async (req, res) =>
  send(res, await svc.updateEntry(req.schoolId!, req.params.id as string, req.body)));

timetableRouter.delete("/:id", authorize("timetable.delete"), validate(idParams), async (req, res) => {
  await svc.deleteEntry(req.schoolId!, req.params.id as string);
  res.status(204).send();
});

export default timetableRouter;
