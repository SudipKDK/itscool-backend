import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { idParams } from "../../../utils/validators.js";
import {
  createEnrollmentSchema,
  updateEnrollmentSchema,
  listEnrollmentsSchema,
  promoteSchema,
  type ListEnrollmentsQuery,
} from "../validators/enrollment.validator.js";
import * as svc from "../services/enrollment.service.js";

const enrollmentRouter = Router();
enrollmentRouter.use(requireAuth, requireSchool);

// GET /enrollments?sectionId=...  (a section's roster)
enrollmentRouter.get("/", authorize("enrollment.list"), validate(listEnrollmentsSchema), async (req, res) => {
  const { items, meta } = await svc.listEnrollments(req.schoolId!, req.query as unknown as ListEnrollmentsQuery);
  send(res, items, 200, meta);
});

enrollmentRouter.post("/", authorize("enrollment.create"), validate(createEnrollmentSchema), async (req, res) =>
  send(res, await svc.createEnrollment(req.schoolId!, req.body), 201));

enrollmentRouter.post("/promote", authorize("enrollment.create"), validate(promoteSchema), async (req, res) =>
  send(res, await svc.promote(req.schoolId!, req.body)));

enrollmentRouter.get("/:id", authorize("enrollment.read"), validate(idParams), async (req, res) =>
  send(res, await svc.getEnrollment(req.schoolId!, req.params.id as string)));

enrollmentRouter.patch("/:id", authorize("enrollment.update"), validate(updateEnrollmentSchema), async (req, res) =>
  send(res, await svc.updateEnrollment(req.schoolId!, req.params.id as string, req.body)));

export { enrollmentRouter };
