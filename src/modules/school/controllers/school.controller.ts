import type { Request, Response } from "express";
import { catchAsync } from "../../../utils/catchAsync.utils.js";
import { send } from "../../../utils/response.js";
import * as schoolService from "../services/school.service.js";

/** POST /schools: no tenant context yet, the school IS the thing being created. */
export const createSchoolHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await schoolService.createSchool(req.body.name, req.user!.id), 201);
});

/** GET /schools/my: cross-tenant by design ("which schools am I in?"). */
export const getMySchoolsHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await schoolService.getMySchools(req.user!.id));
});

/** GET /schools/current: the school selected by x-school-id. */
export const getCurrentSchoolHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await schoolService.getSchoolById(req.schoolId!));
});

export const updateCurrentSchoolHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await schoolService.updateSchool(req.schoolId!, req.body));
});
