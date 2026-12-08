import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { TEMPLATE_KEYS, type TemplateKey } from "../../../config/templates.config.js";
import * as svc from "../services/template.service.js";

const keyParams = z.object({ key: z.enum(TEMPLATE_KEYS) });
const saveSchema = z.object({
  params: keyParams,
  body: z.object({ subject: z.string().trim().max(150).nullable().optional(), body: z.string().trim().min(1, "Write the message").max(2000) }),
});

const templateRouter = Router();
templateRouter.use(requireAuth, requireSchool);

templateRouter.get("/", authorize("template.read"), async (req, res) => send(res, await svc.listTemplates(req.schoolId!)));
templateRouter.put("/:key", authorize("template.update"), validate(saveSchema), async (req, res) =>
  send(res, await svc.saveTemplate(req.schoolId!, req.params.key as TemplateKey, req.body)));
templateRouter.delete("/:key", authorize("template.update"), validate(z.object({ params: keyParams })), async (req, res) =>
  send(res, await svc.resetTemplate(req.schoolId!, req.params.key as TemplateKey)));

export { templateRouter };
