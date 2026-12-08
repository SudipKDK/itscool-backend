import { z } from "zod";
import { paginationQuery } from "../../../utils/pagination.js";
import { id } from "../../../utils/validators.js";

const roleName = z.string({ error: "Role name is required" }).trim().toUpperCase().pipe(z.string().min(1).max(50));

export const addMemberSchema = z.object({
  body: z.object({
    email: z.string({ error: "Email is required" }).trim().toLowerCase().pipe(z.email("Must be a valid email")),
    roleName, // e.g. "TEACHER", "STUDENT"
  }),
});

export const listMembersSchema = z.object({
  query: paginationQuery.extend({
    role: z.string().trim().toUpperCase().max(50).optional(),
    search: z.string().trim().max(100).optional(),
  }),
});

export const removeMemberRoleSchema = z.object({
  params: z.object({ userId: id("user ID"), roleName }),
});

export type AddMemberInput = z.infer<typeof addMemberSchema>["body"];
export type ListMembersQuery = z.infer<typeof listMembersSchema>["query"];
