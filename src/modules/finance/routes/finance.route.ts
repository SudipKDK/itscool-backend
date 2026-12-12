import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { requireModule } from "../../../middleware/auth/requireModule.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { idParams } from "../../../utils/validators.js";
import {
  adjustmentSchema,
  categorySchema,
  collectionReportSchema,
  createInvoiceSchema,
  generateInvoicesSchema,
  listInvoicesSchema,
  listStructuresSchema,
  outstandingReportSchema,
  paymentSchema,
  refundSchema,
  structureSchema,
  updateCategorySchema,
  updateStructureSchema,
  voidSchema,
  remindersSchema,
  type ListInvoicesQuery,
} from "../validators/finance.validator.js";
import * as svc from "../services/finance.service.js";
import { renderReceipt } from "../services/receipt.pdf.js";

const financeRouter = Router();
financeRouter.use(requireAuth, requireSchool, requireModule("fees"));
const sid = (req: { schoolId?: string }) => req.schoolId!;
const pid = (req: { params: Record<string, unknown> }) => req.params.id as string;

// Setup
financeRouter.get("/categories", authorize("fee.list"), async (req, res) => send(res, await svc.listCategories(sid(req))));
financeRouter.post("/categories", authorize("fee.create"), validate(categorySchema), async (req, res) => send(res, await svc.createCategory(sid(req), req.body), 201));
financeRouter.patch("/categories/:id", authorize("fee.create"), validate(updateCategorySchema), async (req, res) => send(res, await svc.updateCategory(sid(req), pid(req), req.body)));
financeRouter.get("/structures", authorize("fee.list"), validate(listStructuresSchema), async (req, res) =>
  send(res, await svc.listStructures(sid(req), req.query.academicYearId as string)));
financeRouter.post("/structures", authorize("fee.create"), validate(structureSchema), async (req, res) => send(res, await svc.createStructure(sid(req), req.body), 201));
financeRouter.patch("/structures/:id", authorize("fee.create"), validate(updateStructureSchema), async (req, res) => send(res, await svc.updateStructure(sid(req), pid(req), req.body)));
financeRouter.delete("/structures/:id", authorize("fee.create"), validate(idParams), async (req, res) => {
  await svc.deleteStructure(sid(req), pid(req));
  res.status(204).send();
});

// Invoices
financeRouter.get("/invoices", authorize("fee.list"), validate(listInvoicesSchema), async (req, res) => {
  const { items, meta } = await svc.listInvoices(sid(req), req.query as unknown as ListInvoicesQuery);
  send(res, items, 200, meta);
});
financeRouter.post("/invoices", authorize("fee.create"), validate(createInvoiceSchema), async (req, res) => send(res, await svc.createInvoice(sid(req), req.body), 201));
financeRouter.post("/invoices/generate", authorize("fee.create"), validate(generateInvoicesSchema), async (req, res) => send(res, await svc.generateInvoices(sid(req), req.body), 201));
financeRouter.post("/invoices/generate/preview", authorize("fee.create"), validate(generateInvoicesSchema), async (req, res) => send(res, await svc.previewInvoices(sid(req), req.body)));
financeRouter.get("/invoices/:id", authorize("fee.list"), validate(idParams), async (req, res) => send(res, await svc.getInvoice(sid(req), pid(req))));
financeRouter.post("/invoices/reminders", authorize("fee.update"), validate(remindersSchema), async (req, res) =>
  send(res, await svc.sendReminders(sid(req), req.body)));
financeRouter.post("/invoices/:id/adjustments", authorize("fee.update"), validate(adjustmentSchema), async (req, res) => send(res, await svc.addAdjustment(sid(req), pid(req), req.body), 201));
financeRouter.post("/invoices/:id/void", authorize("fee.update"), validate(voidSchema), async (req, res) => send(res, await svc.voidInvoice(sid(req), pid(req), req.body.reason)));

// Payments: 201 for a new payment, 200 when an idempotency key replays an earlier one.
financeRouter.post("/invoices/:id/payments", authorize("fee.collect"), validate(paymentSchema), async (req, res) => {
  const { payment, replayed } = await svc.recordPayment(sid(req), pid(req), req.body);
  send(res, payment, replayed ? 200 : 201);
});
financeRouter.post("/payments/:id/refunds", authorize("fee.refund"), validate(refundSchema), async (req, res) => send(res, await svc.refundPayment(sid(req), pid(req), req.body), 201));
// fee.read: staff and guardians; the service limits families to their own children's receipts.
financeRouter.get("/payments/:id/receipt", authorize("fee.read"), validate(idParams), async (req, res) => {
  const { payment: p, school, student, invoice } = await svc.getPaymentForViewer(sid(req), req.user!.id, pid(req));
  const pdf = await renderReceipt({
    school,
    receiptNumber: p.receiptNumber,
    receivedAt: p.receivedAt,
    amount: p.amount,
    method: p.method,
    reference: p.reference,
    note: p.note,
    student,
    invoice: { number: invoice.number, title: invoice.title, totalDue: invoice.totalDue, netPaid: invoice.netPaid, balance: invoice.balance },
    refunds: p.refunds,
  });
  res.status(200).set({ "content-type": "application/pdf", "content-disposition": `attachment; filename="receipt-${p.receiptNumber}.pdf"`, "cache-control": "private, no-store" }).send(pdf);
});

// Reports
financeRouter.get("/reports/collection", authorize("fee.list"), validate(collectionReportSchema), async (req, res) =>
  send(res, await svc.collectionReport(sid(req), req.query.from as string, req.query.to as string)));
financeRouter.get("/reports/outstanding", authorize("fee.list"), validate(outstandingReportSchema), async (req, res) =>
  send(res, await svc.outstandingReport(sid(req), req.query.academicYearId as string, req.query.gradeId as string | undefined)));

export { financeRouter };
