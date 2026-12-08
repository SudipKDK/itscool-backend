import { z } from "zod";
import { paginationQuery } from "../../../utils/pagination.js";

export const listAuditLogsSchema = z.object({
  query: paginationQuery.extend({
    entityType: z.string().trim().max(50).optional(),
    entityId: z.string().trim().max(64).optional(),
    actorId: z.string().trim().max(64).optional(),
    action: z.string().trim().max(100).optional(),
  }),
});

export type ListAuditLogsQuery = z.infer<typeof listAuditLogsSchema>["query"];
