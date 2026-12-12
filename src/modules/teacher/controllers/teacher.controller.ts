import type { Request, Response } from 'express';
import { catchAsync } from '../../../utils/catchAsync.utils.js';
import { send } from '../../../utils/response.js';
import * as teacherService from '../services/teacher.service.js';
import type { ListTeachersQuery } from '../validators/teacher.validator.js';
import type { ListSectionsQuery } from '../../classes/validators/classes.validator.js';

export const createTeacher = catchAsync(async (req: Request, res: Response) => {
  send(res, await teacherService.createTeacherProfile(req.schoolId!, req.body), 201);
});

export const getTeachers = catchAsync(async (req: Request, res: Response) => {
  const { items, meta } = await teacherService.listTeachers(req.schoolId!, req.query as unknown as ListTeachersQuery);
  send(res, items, 200, meta);
});

export const getMe = catchAsync(async (req: Request, res: Response) => {
  send(res, await teacherService.getMyTeacherProfile(req.schoolId!, req.user!.id));
});

export const getMySections = catchAsync(async (req: Request, res: Response) => {
  send(res, await teacherService.getMySections(req.schoolId!, req.user!.id, req.query as unknown as ListSectionsQuery));
});

export const getTeacherById = catchAsync(async (req: Request, res: Response) => {
  send(res, await teacherService.getTeacherById(req.schoolId!, req.params.id as string));
});

export const updateTeacher = catchAsync(async (req: Request, res: Response) => {
  send(res, await teacherService.updateTeacher(req.schoolId!, req.params.id as string, req.body));
});

export const updateMe = catchAsync(async (req: Request, res: Response) => {
  send(res, await teacherService.updateMyProfile(req.schoolId!, req.user!.id, req.body));
});
