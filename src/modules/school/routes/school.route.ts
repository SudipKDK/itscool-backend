import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { createSchoolSchema, holidayParams, holidaySchema, holidaysQuerySchema, logoSchema, schoolIdParams, updateSchoolSchema } from "../validators/school.validator.js";
import * as schoolService from "../services/school.service.js";
import { send } from "../../../utils/response.js";
import * as schoolController from "../controllers/school.controller.js";

const schoolRouter = Router();

// Public on purpose: a logo is shown on sign-in screens and in emails. Only the current versioned
// URL (?v=<logoUpdatedAt ms>) is cached forever; any other URL is revalidated, so a new logo shows.
schoolRouter.get("/:id/logo", validate(schoolIdParams), async (req, res) => {
  const logo = await schoolService.getLogo(req.params.id as string);
  const pinned = logo.version !== null && req.query.v === String(logo.version);
  res.set({ "Content-Type": logo.type, "Cache-Control": pinned ? "public, max-age=31536000, immutable" : "public, no-cache", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" });
  res.send(logo.bytes);
});

schoolRouter.use(requireAuth);

schoolRouter.post("/", validate(createSchoolSchema), schoolController.createSchoolHandler);
schoolRouter.get("/my", schoolController.getMySchoolsHandler);

schoolRouter.get("/current", requireSchool, authorize("school.read"), schoolController.getCurrentSchoolHandler);
schoolRouter.patch(
  "/current",
  requireSchool,
  authorize("school.update"),
  validate(updateSchoolSchema),
  schoolController.updateCurrentSchoolHandler
);

schoolRouter.put("/current/logo", requireSchool, authorize("school.update"), validate(logoSchema), async (req, res) => send(res, await schoolService.setLogo(req.schoolId!, req.body.dataUrl)));
schoolRouter.delete("/current/logo", requireSchool, authorize("school.update"), async (req, res) => send(res, await schoolService.removeLogo(req.schoolId!)));
schoolRouter.get("/current/roles", requireSchool, authorize("user.list"), async (req, res) => send(res, await schoolService.listRoles(req.schoolId!)));
schoolRouter.get("/current/holidays", requireSchool, authorize("school.read"), validate(holidaysQuerySchema), async (req, res) =>
  send(res, await schoolService.listHolidays(req.schoolId!, req.query.from as string, req.query.to as string)));
schoolRouter.post("/current/holidays", requireSchool, authorize("academicYear.create"), validate(holidaySchema), async (req, res) => send(res, await schoolService.addHoliday(req.schoolId!, req.body), 201));
schoolRouter.delete("/current/holidays/:holidayId", requireSchool, authorize("academicYear.create"), validate(holidayParams), async (req, res) => {
  await schoolService.removeHoliday(req.schoolId!, req.params.holidayId as string);
  res.status(204).send();
});

export { schoolRouter };
