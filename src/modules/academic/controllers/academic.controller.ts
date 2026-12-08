import type { Request, Response } from 'express';
import { catchAsync } from '../../../utils/catchAsync.utils.js';
import { send } from '../../../utils/response.js';
import * as academicService from '../services/academic.service.js';

const p = (req: Request, key: string) => req.params[key] as string;

// ─── Academic Years ──────────────────────────────────────────────────────────

export const createAcademicYear = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.createAcademicYear(req.schoolId!, req.body), 201);
});

export const listAcademicYears = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.listAcademicYears(req.schoolId!));
});

export const getCurrentAcademicYear = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.getCurrentAcademicYear(req.schoolId!));
});

export const getAcademicYearById = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.getAcademicYearById(req.schoolId!, p(req, 'id')));
});

export const updateAcademicYear = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.updateAcademicYear(req.schoolId!, p(req, 'id'), req.body));
});

export const setCurrentAcademicYear = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.setCurrentAcademicYear(req.schoolId!, p(req, 'id')));
});

export const deleteAcademicYear = catchAsync(async (req: Request, res: Response) => {
  await academicService.deleteAcademicYear(req.schoolId!, p(req, 'id'));
  res.status(204).send();
});

// ─── Terms ───────────────────────────────────────────────────────────────────

export const createTerm = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.createTerm(req.schoolId!, p(req, 'yearId'), req.body), 201);
});

export const listTerms = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.listTerms(req.schoolId!, p(req, 'yearId')));
});

export const updateTerm = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.updateTerm(req.schoolId!, p(req, 'yearId'), p(req, 'termId'), req.body));
});

export const deleteTerm = catchAsync(async (req: Request, res: Response) => {
  await academicService.deleteTerm(req.schoolId!, p(req, 'yearId'), p(req, 'termId'));
  res.status(204).send();
});

// ─── Subjects ─────────────────────────────────────────────────────────────────

export const createSubject = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.createSubject(req.schoolId!, req.body), 201);
});

export const getSubjects = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.listSubjects(req.schoolId!));
});

export const getSubjectById = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.getSubjectById(req.schoolId!, p(req, 'id')));
});

export const updateSubject = catchAsync(async (req: Request, res: Response) => {
  send(res, await academicService.updateSubject(req.schoolId!, p(req, 'id'), req.body));
});

export const deleteSubject = catchAsync(async (req: Request, res: Response) => {
  await academicService.deleteSubject(req.schoolId!, p(req, 'id'));
  res.status(204).send();
});
