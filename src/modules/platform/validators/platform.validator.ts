import { z } from "zod";
import { id } from "../../../utils/validators.js";
import { MODULE_IDS, PLAN_IDS } from "../../../config/plans.config.js";

const email = z.string().trim().toLowerCase().pipe(z.email("Must be a valid email").max(254));
const schoolParams = z.object({ id: id("school ID") });

export const listSchoolsSchema = z.object({
  query: z.object({ search: z.string().trim().max(100).optional(), status: z.enum(["ACTIVE", "SUSPENDED"]).optional() }),
});
export const schoolSchema = z.object({ params: schoolParams });
export const createSchoolSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2, "School name must be at least 2 characters").max(100),
    brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Brand color must be a hex color like #0f766e").transform((c) => c.toLowerCase()).nullish(),
    adminEmail: email,
  }),
});
export const suspendSchema = z.object({ params: schoolParams, body: z.object({ reason: z.string().trim().min(3, "Give a reason").max(500) }) });
export const addAdminSchema = z.object({ params: schoolParams, body: z.object({ email }) });
export const removeAdminSchema = z.object({ params: z.object({ id: id("school ID"), userId: id("user ID") }) });
export const subscriptionSchema = z.object({
  params: schoolParams,
  body: z.object({ plan: z.enum(PLAN_IDS), modules: z.array(z.enum(MODULE_IDS)).max(MODULE_IDS.length) }),
});
