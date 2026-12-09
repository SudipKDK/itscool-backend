/**
 * Student Controller: extract validated input, call the service, send the response.
 */
import type { Request, Response } from "express";
import { catchAsync } from "../../../utils/catchAsync.utils.js";
import { send } from "../../../utils/response.js";
import * as studentService from "../services/student.service.js";
import * as guardianService from "../../guardian/services/guardian.service.js";
import * as examService from "../../exam/services/exam.service.js";
import * as assignmentService from "../../assignment/services/assignment.service.js";
import * as financeService from "../../finance/services/finance.service.js";
import type { ListStudentsQuery } from "../validators/student.validator.js";

export const createStudentHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await studentService.createStudent(req.schoolId!, req.body), 201);
});

export const importStudentsHandler = catchAsync(async (req: Request, res: Response) => {
  const { rows, dryRun } = req.body;
  send(res, await studentService.importStudents(req.schoolId!, rows, dryRun), dryRun ? 200 : 201);
});

export const getMyStudentHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await studentService.getMyStudent(req.schoolId!, req.user!.id));
});

export const getStudentHandler =catchAsync(async (req: Request, res: Response) => {
  send(res, await studentService.getStudentForViewer(req.schoolId!, req.user!.id, req.params.id as string));
});

export const listStudentsHandler = catchAsync(async (req: Request, res: Response) => {
  const { items, meta } = await studentService.listStudents(req.schoolId!, req.query as unknown as ListStudentsQuery);
  send(res, items, 200, meta);
});

/** Includes status changes (WITHDRAWN, GRADUATED, ...): students are never hard-deleted. */
export const updateStudentHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await studentService.updateStudent(req.schoolId!, req.params.id as string, req.body));
});

export const linkGuardianHandler = catchAsync(async (req: Request, res: Response) => {
  const { guardianId, ...flags } = req.body;
  send(res, await guardianService.linkGuardian(req.schoolId!, req.params.id as string, guardianId, flags), 201);
});

export const unlinkGuardianHandler = catchAsync(async (req: Request, res: Response) => {
  await guardianService.unlinkGuardian(req.schoolId!, req.params.id as string, req.params.guardianId as string);
  res.status(204).send();
});

export const getStudentTimetableHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await studentService.getStudentTimetable(req.schoolId!, req.user!.id, req.params.id as string));
});

export const linkStudentUserHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await studentService.linkStudentUser(req.schoolId!, req.params.id as string, req.body.email));
});

export const getStudentResultsHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await examService.studentResults(req.schoolId!, req.user!.id, req.params.id as string));
});

export const getReportCardPdfHandler = catchAsync(async (req: Request, res: Response) => {
  const { pdf, filename } = await examService.reportCardPdf(req.schoolId!, req.user!.id, req.params.id as string, req.params.examId as string);
  res
    .status(200)
    .set({
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "private, no-store", // personal results: never in shared caches
    })
    .send(pdf);
});

export const getStudentAssignmentsHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await assignmentService.studentAssignments(req.schoolId!, req.user!.id, req.params.id as string));
});

export const submitAssignmentHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await assignmentService.submit(req.schoolId!, req.user!.id, req.params.id as string, req.params.assignmentId as string, req.body));
});

export const getStudentFinanceHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await financeService.studentStatement(req.schoolId!, req.user!.id, req.params.id as string));
});
