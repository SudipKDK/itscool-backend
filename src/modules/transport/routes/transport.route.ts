import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { requireModule } from "../../../middleware/auth/requireModule.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { idParams } from "../../../utils/validators.js";
import { addRiderSchema, addStopSchema, createRouteSchema, stopParams, updateRouteSchema } from "../validators/transport.validator.js";
import * as svc from "../services/transport.service.js";

const transportRouter = Router();
transportRouter.use(requireAuth, requireSchool, requireModule("transport"));
const pid = (req: { params: Record<string, unknown> }) => req.params.id as string;

transportRouter.get("/routes", authorize("transport.read"), async (req, res) => send(res, await svc.listRoutes(req.schoolId!)));
transportRouter.post("/routes", authorize("transport.manage"), validate(createRouteSchema), async (req, res) => send(res, await svc.createRoute(req.schoolId!, req.body), 201));
transportRouter.patch("/routes/:id", authorize("transport.manage"), validate(updateRouteSchema), async (req, res) => send(res, await svc.updateRoute(req.schoolId!, pid(req), req.body)));
transportRouter.delete("/routes/:id", authorize("transport.manage"), validate(idParams), async (req, res) => {
  await svc.deleteRoute(req.schoolId!, pid(req));
  res.status(204).send();
});
transportRouter.post("/routes/:id/stops", authorize("transport.manage"), validate(addStopSchema), async (req, res) => send(res, await svc.addStop(req.schoolId!, pid(req), req.body), 201));
transportRouter.delete("/routes/:id/stops/:stopId", authorize("transport.manage"), validate(stopParams), async (req, res) =>
  send(res, await svc.removeStop(req.schoolId!, pid(req), req.params.stopId as string)));
transportRouter.post("/routes/:id/riders", authorize("transport.manage"), validate(addRiderSchema), async (req, res) => send(res, await svc.addRider(req.schoolId!, pid(req), req.body), 201));
transportRouter.delete("/riders/:id", authorize("transport.manage"), validate(idParams), async (req, res) => send(res, await svc.removeRider(req.schoolId!, pid(req))));

export { transportRouter };
