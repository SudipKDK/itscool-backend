import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { requireModule } from "../../../middleware/auth/requireModule.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { idParams } from "../../../utils/validators.js";
import { createBookSchema, issueSchema, listBooksSchema, listLoansSchema, updateBookSchema } from "../validators/library.validator.js";
import * as svc from "../services/library.service.js";

const libraryRouter = Router();
libraryRouter.use(requireAuth, requireSchool, requireModule("library"));

libraryRouter.get("/summary", authorize("library.read"), async (req, res) => send(res, await svc.summary(req.schoolId!)));
libraryRouter.get("/books", authorize("library.read"), validate(listBooksSchema), async (req, res) =>
  send(res, await svc.listBooks(req.schoolId!, req.query.search as string | undefined)));
libraryRouter.post("/books", authorize("library.manage"), validate(createBookSchema), async (req, res) => send(res, await svc.createBook(req.schoolId!, req.body), 201));
libraryRouter.patch("/books/:id", authorize("library.manage"), validate(updateBookSchema), async (req, res) =>
  send(res, await svc.updateBook(req.schoolId!, req.params.id as string, req.body)));
libraryRouter.delete("/books/:id", authorize("library.manage"), validate(idParams), async (req, res) => {
  await svc.deleteBook(req.schoolId!, req.params.id as string);
  res.status(204).send();
});

libraryRouter.get("/loans", authorize("library.read"), validate(listLoansSchema), async (req, res) =>
  send(res, await svc.listLoans(req.schoolId!, req.query as unknown as { status: "out" | "overdue" | "returned"; studentId?: string })));
libraryRouter.post("/loans", authorize("library.manage"), validate(issueSchema), async (req, res) => send(res, await svc.issue(req.schoolId!, req.body), 201));
libraryRouter.post("/loans/:id/return", authorize("library.manage"), validate(idParams), async (req, res) => send(res, await svc.returnLoan(req.schoolId!, req.params.id as string)));

export { libraryRouter };
