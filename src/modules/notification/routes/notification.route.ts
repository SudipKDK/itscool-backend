import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { listNotificationsSchema, notificationIdSchema, preferencesSchema } from "../validators/notification.validator.js";
import * as svc from "../services/notification.service.js";
import type { Pagination } from "../../../utils/pagination.js";

/** The signed-in user's own inbox in the selected school; any member (school.read). */
const notificationRouter = Router();
notificationRouter.use(requireAuth, requireSchool, authorize("school.read"));

notificationRouter.get("/", validate(listNotificationsSchema), async (req, res) => {
  const { items, meta } = await svc.listMine(req.schoolId!, req.user!.id, req.query as unknown as Pagination & { unread?: boolean });
  send(res, items, 200, meta);
});
notificationRouter.post("/read-all", async (req, res) => send(res, { updated: await svc.markAllRead(req.schoolId!, req.user!.id) }));
notificationRouter.get("/preferences", async (req, res) => send(res, await svc.getMyPreferences(req.schoolId!, req.user!.id)));
notificationRouter.patch("/preferences", validate(preferencesSchema), async (req, res) =>
  send(res, await svc.updateMyPreferences(req.schoolId!, req.user!.id, req.body)));
notificationRouter.post("/:id/read", validate(notificationIdSchema), async (req, res) => {
  await svc.markRead(req.schoolId!, req.user!.id, req.params.id as string);
  res.status(204).send();
});

export { notificationRouter };
