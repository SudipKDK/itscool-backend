import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { idParams } from "../../../utils/validators.js";
import { createAdmissionSchema, enrolSchema, listAdmissionsSchema, updateAdmissionSchema } from "../validators/admission.validator.js";
import * as svc from "../services/admission.service.js";

// Viewing needs admission.list (not student.list: teachers have that); changing needs student.create.
export const admissionRouter = Router();
admissionRouter.use(requireAuth, requireSchool);

const pid = (req: { params: Record<string, unknown> }) => req.params.id as string;
admissionRouter.get("/", authorize("admission.list"), validate(listAdmissionsSchema), async (req, res) => {
  const { items, meta } = await svc.listAdmissions(req.schoolId!, req.query as unknown as Parameters<typeof svc.listAdmissions>[1]);
  send(res, items, 200, meta);
});
admissionRouter.post("/", authorize("student.create"), validate(createAdmissionSchema), async (req, res) => send(res, await svc.createAdmission(req.schoolId!, req.body), 201));
admissionRouter.patch("/:id", authorize("student.create"), validate(updateAdmissionSchema), async (req, res) => send(res, await svc.updateAdmission(req.schoolId!, pid(req), req.body)));
admissionRouter.delete("/:id", authorize("student.create"), validate(idParams), async (req, res) => {
  await svc.deleteAdmission(req.schoolId!, pid(req));
  res.status(204).send();
});
admissionRouter.post("/:id/enrol", authorize("student.create"), validate(enrolSchema), async (req, res) => send(res, await svc.enrol(req.schoolId!, pid(req), req.body), 201));
