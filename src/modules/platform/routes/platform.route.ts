import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSuperAdmin } from "../../../middleware/auth/requireSuperAdmin.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import * as v from "../validators/platform.validator.js";
import * as svc from "../services/platform.service.js";

/** /platform: cross-school administration. No x-school-id: these act on the platform itself. */
const platformRouter = Router();
platformRouter.use(requireAuth, requireSuperAdmin);

const sid = (p: Record<string, unknown>) => p.id as string;
platformRouter.get("/overview", async (_req, res) => send(res, await svc.overview()));
platformRouter.get("/plans", (_req, res) => send(res, svc.catalog()));
platformRouter.put("/schools/:id/subscription", validate(v.subscriptionSchema), async (req, res) => send(res, await svc.setSubscription(sid(req.params), req.body)));
platformRouter.get("/schools", validate(v.listSchoolsSchema), async (req, res) =>
  send(res, await svc.listSchools(req.query as { search?: string; status?: "ACTIVE" | "SUSPENDED" })));
platformRouter.post("/schools", validate(v.createSchoolSchema), async (req, res) => send(res, await svc.createSchool(req.body), 201));
platformRouter.get("/schools/:id", validate(v.schoolSchema), async (req, res) => send(res, await svc.getSchool(sid(req.params))));
platformRouter.post("/schools/:id/suspend", validate(v.suspendSchema), async (req, res) => send(res, await svc.suspendSchool(sid(req.params), req.body.reason)));
platformRouter.post("/schools/:id/restore", validate(v.schoolSchema), async (req, res) => send(res, await svc.restoreSchool(sid(req.params))));
platformRouter.post("/schools/:id/admins", validate(v.addAdminSchema), async (req, res) => send(res, await svc.addAdmin(sid(req.params), req.body.email), 201));
platformRouter.delete("/schools/:id/admins/:userId", validate(v.removeAdminSchema), async (req, res) =>
  send(res, await svc.removeAdmin(sid(req.params), req.params.userId as string)));

export { platformRouter };
