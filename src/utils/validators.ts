import { z } from "zod";

/** Primary keys are Prisma cuid()s; rejecting other shapes early avoids pointless DB hits. */
export const id = (label = "ID") => z.string({ error: `${label} is required` }).regex(/^c[a-z0-9]{20,32}$/, `Invalid ${label}`);

export const idParams = z.object({ params: z.object({ id: id() }) });

/** "2026-09-01" or a full ISO date-time; parsed to a Date. */
export const isoDate = z
  .union([z.iso.date(), z.iso.datetime({ offset: true })], { error: "Must be an ISO 8601 date or date-time" })
  .transform((s) => new Date(s));

/** A date of birth: a real date that isn't in the future. */
const FUTURE_BIRTH = "Date of birth can't be in the future";
export const birthDate = isoDate.refine((d) => d <= new Date(), FUTURE_BIRTH);
/** The same, kept as a "YYYY-MM-DD" string for records that store the day only. */
export const birthDay = z.iso.date().refine((d) => new Date(d) <= new Date(), FUTURE_BIRTH);

export const name = (max = 100) => z.string().trim().min(1, "Cannot be empty").max(max, "Too long");

/** Optional, clearable text: "" or null clears it, undefined leaves it unchanged. */
export const optionalText = (max = 200) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v === "" ? null : v))
    .optional();

/** An admission number, stored in capitals so "adm-8001" and "ADM-8001" can't both exist. */
export const admissionNumber = optionalText(50).transform((v) => v?.toUpperCase() ?? v);

export const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be HH:mm (e.g. 09:00)");

export const DAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"] as const;
