import { AppError } from "./AppError.js";

/**
 * Database unique indexes are case-sensitive, so "mathematics" would sit next to "Mathematics".
 * `find` looks up a clashing row for the given case-insensitive filter (excluding the row being edited).
 */
export async function assertUniqueIgnoringCase(
  find: (match: { equals: string; mode: "insensitive" }) => Promise<unknown>,
  value: string | null | undefined,
  message: string
): Promise<void> {
  if (value && (await find({ equals: value, mode: "insensitive" }))) throw new AppError("CONFLICT", message, 409);
}

/** Do two [start, end) ranges overlap? Works for Dates and for "HH:mm" strings. */
export const overlaps = <T extends Date | string>(a: { start: T; end: T }, b: { start: T; end: T }) => a.start < b.end && b.start < a.end;
