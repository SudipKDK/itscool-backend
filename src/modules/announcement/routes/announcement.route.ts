import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { idParams } from "../../../utils/validators.js";
import {
  createAnnouncementSchema,
  updateAnnouncementSchema,
  listAnnouncementsSchema,
  type ListAnnouncementsQuery,
} from "../validators/announcement.validator.js";
import * as svc from "../services/announcement.service.js";

const announcementRouter = Router();
announcementRouter.use(requireAuth, requireSchool);

announcementRouter.get("/", authorize("announcement.list"), validate(listAnnouncementsSchema), async (req, res) => {
  const { items, meta } = await svc.listAnnouncements(req.schoolId!, req.user!.id, req.query as unknown as ListAnnouncementsQuery);
  send(res, items, 200, meta);
});
announcementRouter.post("/", authorize("announcement.create"), validate(createAnnouncementSchema), async (req, res) =>
  send(res, await svc.createAnnouncement(req.schoolId!, req.user!.id, req.body), 201));
announcementRouter.get("/:id", authorize("announcement.read"), validate(idParams), async (req, res) =>
  send(res, await svc.getAnnouncement(req.schoolId!, req.user!.id, req.params.id as string)));
// Who has and hasn't read it: for the people who post notices.
announcementRouter.get("/:id/readers", authorize("announcement.create"), validate(idParams), async (req, res) =>
  send(res, await svc.listReaders(req.schoolId!, req.user!.id, req.params.id as string)));
announcementRouter.post("/:id/read", authorize("announcement.read"), validate(idParams), async (req, res) => {
  await svc.markRead(req.schoolId!, req.user!.id, req.params.id as string);
  res.status(204).send();
});
announcementRouter.patch("/:id", authorize("announcement.update"), validate(updateAnnouncementSchema), async (req, res) =>
  send(res, await svc.updateAnnouncement(req.schoolId!, req.user!.id, req.params.id as string, req.body)));
announcementRouter.delete("/:id", authorize("announcement.delete"), validate(idParams), async (req, res) => {
  await svc.deleteAnnouncement(req.schoolId!, req.user!.id, req.params.id as string);
  res.status(204).send();
});

export { announcementRouter };
