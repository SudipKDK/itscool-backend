import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { listAuditLogsSchema, type ListAuditLogsQuery } from "../validators/audit.validator.js";
import * as auditService from "../services/audit.service.js";

const auditRouter = Router();
auditRouter.use(requireAuth, requireSchool);

auditRouter.get("/", authorize("audit.list"), validate(listAuditLogsSchema), async (req, res) => {
  const { items, meta } = await auditService.listAuditLogs(req.schoolId!, req.query as unknown as ListAuditLogsQuery);
  send(res, items, 200, meta);
});

export { auditRouter };
