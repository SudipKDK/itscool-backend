import { z } from "zod";
import { id, name } from "../../../utils/validators.js";

/** ISBN-10 or ISBN-13, stored without spaces or hyphens; "" or null clears it. */
const isbn = z
  .string()
  .trim()
  .transform((v) => v.replace(/[-\s]/g, "").toUpperCase())
  .pipe(z.union([z.literal(""), z.string().regex(/^(?:97[89]\d{10}|\d{9}[\dX])$/, "ISBN should be 10 or 13 digits")]))
  .transform((v) => v || null)
  .nullable();
const copies = z.number().int("Whole copies only").min(1, "At least 1 copy").max(500, "At most 500 copies");
const day = z.iso.date({ error: "Use YYYY-MM-DD" });

export const createBookSchema = z.object({
  body: z.object({ title: name(200), author: name(120), isbn: isbn.optional(), copies }),
});

export const updateBookSchema = z.object({
  params: z.object({ id: id("book ID") }),
  body: z
    .object({ title: name(200).optional(), author: name(120).optional(), isbn: isbn.optional(), copies: copies.optional() })
    .refine((b) => Object.values(b).some((v) => v !== undefined), "Nothing to update"),
});

export const listBooksSchema = z.object({ query: z.object({ search: z.string().trim().max(100).optional() }) });

export const listLoansSchema = z.object({
  query: z.object({ status: z.enum(["out", "overdue", "returned"]).default("out"), studentId: id("student ID").optional() }),
});

export const issueSchema = z.object({
  body: z.object({ bookId: id("book ID"), studentId: id("student ID"), dueOn: day.optional() }),
});

export type CreateBookInput = z.infer<typeof createBookSchema>["body"];
export type UpdateBookInput = z.infer<typeof updateBookSchema>["body"];
export type IssueInput = z.infer<typeof issueSchema>["body"];
