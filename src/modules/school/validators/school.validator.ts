import { z } from "zod";
import { id, name } from "../../../utils/validators.js";

// ─── Create School ────────────────────────────────────────────────────────────

export const createSchoolSchema = z.object({
  body: z.object({
    name: z
      .string({ error: "School name is required" })
      .trim()
      .min(2, "School name must be at least 2 characters")
      .max(100, "School name must be at most 100 characters"),
  }),
});

// ─── Update School ────────────────────────────────────────────────────────────

export const updateSchoolSchema = z.object({
  body: z
    .object({
      name: createSchoolSchema.shape.body.shape.name.optional(),
      brandColor: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, "Brand color must be a hex color like #0f766e")
        .transform((c) => c.toLowerCase())
        .nullable()
        .optional(),
    })
    .refine((b) => b.name !== undefined || b.brandColor !== undefined, "Nothing to update"),
});

export const logoSchema = z.object({ body: z.object({ dataUrl: z.string().max(400_000, "The logo must be 200 KB or smaller") }) });
export const schoolIdParams = z.object({ params: z.object({ id: id("school ID") }) });
const isoDay = z.iso.date({ error: "Date must be YYYY-MM-DD" });
export const holidaysQuerySchema = z.object({
  query: z.object({ from: isoDay, to: isoDay }).refine((q) => q.from <= q.to, { path: ["to"], error: "from must be on or before to" }),
});
export const holidaySchema = z.object({ body: z.object({ date: isoDay, name: name(100) }) });
export const holidayParams = z.object({ params: z.object({ holidayId: id("holiday ID") }) });

// ─── Inferred Types ───────────────────────────────────────────────────────────

export type CreateSchoolInput = z.infer<typeof createSchoolSchema>["body"];
export type UpdateSchoolInput = z.infer<typeof updateSchoolSchema>["body"];
