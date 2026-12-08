import { once } from "node:events";
import { Router, type Request, type Response } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { requireModule } from "../../../middleware/auth/requireModule.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { CSV_BOM, csvRow } from "../../../utils/csv.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import * as v from "../validators/report.validator.js";
import * as svc from "../services/report.service.js";
import * as exp from "../services/export.service.js";

const reportRouter = Router();
reportRouter.use(requireAuth, requireSchool);
type Q = Record<string, string | number | undefined>;
const q = (req: Request) => req.query as unknown as Q;

reportRouter.get("/overview", authorize("report.read"), validate(v.overviewSchema), async (req, res) =>
  send(res, await svc.overview(req.schoolId!, q(req).academicYearId as string | undefined)));
reportRouter.get("/attendance/trend", authorize("report.read"), validate(v.trendSchema), async (req, res) =>
  send(res, await svc.attendanceTrend(req.schoolId!, q(req).from as string, q(req).to as string, q(req).sectionId as string | undefined)));
reportRouter.get("/attendance/sections", authorize("report.read"), validate(v.rangeSchema), async (req, res) =>
  send(res, await svc.sectionAttendance(req.schoolId!, q(req).from as string, q(req).to as string)));
reportRouter.get("/attendance/at-risk", authorize("report.read"), validate(v.atRiskSchema), async (req, res) =>
  send(res, await svc.atRiskStudents(req.schoolId!, q(req) as { from: string; to: string; threshold: number; minDays: number; sectionId?: string })));
reportRouter.get("/exams/:examId", requireModule("exams"), authorize("report.read"), validate(v.examParams), async (req, res) =>
  send(res, await svc.examAnalysis(req.schoolId!, req.params.examId as string)));
reportRouter.get("/finance/monthly", requireModule("fees"), authorize("report.read"), validate(v.yearSchema), async (req, res) =>
  send(res, await svc.financeMonthly(req.schoolId!, q(req).academicYearId as string)));

/**
 * Stream a dataset as CSV, honouring back-pressure. The dataset is built (and its inputs checked)
 * before any byte is sent, so ordinary errors still get a JSON response. Every export is audited
 * with its parameters and row count: these files carry personal data in bulk.
 */
async function streamCsv(req: Request, res: Response, dataset: exp.Dataset) {
  res.status(200).set({
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="${dataset.filename}-${new Date().toISOString().slice(0, 10)}.csv"`,
    "cache-control": "private, no-store",
  });
  res.write(CSV_BOM + csvRow(dataset.header));
  let rows = 0;
  let aborted = false;
  // One close promise for the whole export: racing a fresh once(res, "close") per drain leaks listeners.
  const closed = once(res, "close").catch(() => undefined);
  try {
    for await (const row of dataset.rows) {
      if (res.destroyed) {
        aborted = true; // client went away: stop paging, but rows already sent are still audited
        break;
      }
      // 'drain' never fires on an aborted response, so wait for whichever comes first.
      if (!res.write(csvRow(row))) {
        const ac = new AbortController();
        await Promise.race([once(res, "drain", { signal: ac.signal }).catch(() => undefined), closed]);
        ac.abort();
      }
      rows++;
    }
  } catch (err) {
    req.log?.error({ err }, "csv export failed mid-stream");
    res.destroy(err as Error); // headers are gone; cutting the connection marks the file incomplete
    aborted = true;
  }
  if (!aborted) res.end();
  await recordAudit({
    schoolId: req.schoolId!,
    action: "report.export",
    entityType: "Report",
    entityId: dataset.filename,
    newValues: { query: req.query, rows, ...(aborted && { aborted: true }) },
  }).catch((err: unknown) => req.log?.error({ err }, "export audit failed"));
}

reportRouter.get("/export/students.csv", authorize("report.export"), validate(v.exportStudentsSchema), async (req, res) =>
  streamCsv(req, res, await exp.studentsDataset(req.schoolId!, q(req).academicYearId as string | undefined)));
reportRouter.get("/export/attendance.csv", authorize("report.export"), validate(v.exportAttendanceSchema), async (req, res) =>
  streamCsv(req, res, await exp.attendanceDataset(req.schoolId!, q(req).from as string, q(req).to as string, q(req).sectionId as string | undefined)));
reportRouter.get("/export/exam-results.csv", requireModule("exams"), authorize("report.export"), validate(v.exportExamSchema), async (req, res) =>
  streamCsv(req, res, await exp.examResultsDataset(req.schoolId!, q(req).examId as string)));
reportRouter.get("/export/invoices.csv", requireModule("fees"), authorize("report.export"), validate(v.exportInvoicesSchema), async (req, res) =>
  streamCsv(req, res, await exp.invoicesDataset(req.schoolId!, q(req).academicYearId as string)));
reportRouter.get("/export/payments.csv", requireModule("fees"), authorize("report.export"), validate(v.exportPaymentsSchema), async (req, res) =>
  streamCsv(req, res, await exp.paymentsDataset(req.schoolId!, q(req).from as string, q(req).to as string)));

export { reportRouter };
