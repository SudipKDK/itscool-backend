import { z } from "zod";
import { paginationQuery } from "../../../utils/pagination.js";
import { idParams } from "../../../utils/validators.js";

export const listNotificationsSchema = z.object({
  query: paginationQuery.extend({ unread: z.enum(["true", "false"]).transform((v) => v === "true").optional() }),
});
export const notificationIdSchema = idParams;
export const preferencesSchema = z.object({
  body: z
    .object({ notifyEmail: z.boolean().optional(), notifyInApp: z.boolean().optional() })
    .refine((b) => b.notifyEmail !== undefined || b.notifyInApp !== undefined, { error: "Nothing to update" }),
});
