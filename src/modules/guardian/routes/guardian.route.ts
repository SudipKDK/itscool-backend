import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { idParams } from "../../../utils/validators.js";
import {
  createGuardianSchema,
  updateGuardianSchema,
  listGuardiansSchema,
  linkUserSchema,
  type ListGuardiansQuery,
} from "../validators/guardian.validator.js";
import * as svc from "../services/guardian.service.js";

const guardianRouter = Router();
guardianRouter.use(requireAuth, requireSchool);

guardianRouter.get("/", authorize("guardian.list"), validate(listGuardiansSchema), async (req, res) => {
  const { items, meta } = await svc.listGuardians(req.schoolId!, req.query as unknown as ListGuardiansQuery);
  send(res, items, 200, meta);
});

guardianRouter.post("/", authorize("guardian.create"), validate(createGuardianSchema), async (req, res) =>
  send(res, await svc.createGuardian(req.schoolId!, req.body), 201));

// Self-scoped, so any member of the school may ask (school.read, like /teachers/me); must precede /:id.
guardianRouter.get("/me", authorize("school.read"), async (req, res) =>
  send(res, await svc.getMyGuardian(req.schoolId!, req.user!.id)));

guardianRouter.get("/:id", authorize("guardian.read"), validate(idParams), async (req, res) =>
  send(res, await svc.getGuardian(req.schoolId!, req.params.id as string)));

guardianRouter.patch("/:id", authorize("guardian.update"), validate(updateGuardianSchema), async (req, res) =>
  send(res, await svc.updateGuardian(req.schoolId!, req.params.id as string, req.body)));

guardianRouter.post("/:id/link-user", authorize("guardian.update"), validate(linkUserSchema), async (req, res) =>
  send(res, await svc.linkUser(req.schoolId!, req.params.id as string, req.body.email)));

export { guardianRouter };
