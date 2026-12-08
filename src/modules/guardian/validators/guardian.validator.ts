import { z } from "zod";
import { paginationQuery } from "../../../utils/pagination.js";
import { id, name, optionalText } from "../../../utils/validators.js";

export const guardianBody = z.object({
  firstName: name(100),
  lastName: name(100),
  email: z.string().trim().toLowerCase().pipe(z.email("Must be a valid email")).nullish(),
  phone: z.string().trim().regex(/^\+?[\d\s()-]{6,20}$/, "Invalid phone number").nullish(),
  occupation: optionalText(100),
});

export const createGuardianSchema = z.object({ body: guardianBody });

export const updateGuardianSchema = z.object({
  params: z.object({ id: id("guardian ID") }),
  body: guardianBody.partial().extend({ notifyEmail: z.boolean().optional(), notifyInApp: z.boolean().optional() }),
});

/** Give a guardian portal access by linking their registered account (by email). */
export const linkUserSchema = z.object({
  params: z.object({ id: id("guardian ID") }),
  body: z.object({ email: z.string().trim().toLowerCase().pipe(z.email("Must be a valid email")) }),
});

export const listGuardiansSchema = z.object({
  query: paginationQuery.extend({ search: z.string().trim().max(100).optional() }),
});

export const linkFlags = z.object({
  relationship: name(50), // "Mother", "Father", "Uncle", ...
  isPrimary: z.boolean().optional().default(false),
  isEmergencyContact: z.boolean().optional().default(false),
  canPickUp: z.boolean().optional().default(false),
});

export type CreateGuardianInput = z.infer<typeof guardianBody>;
export type UpdateGuardianInput = z.infer<typeof updateGuardianSchema>["body"];
export type ListGuardiansQuery = z.infer<typeof listGuardiansSchema>["query"];
export type LinkFlags = z.infer<typeof linkFlags>;
