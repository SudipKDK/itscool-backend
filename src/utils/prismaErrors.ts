import { Prisma } from "../generated/prisma/client.js";

/** P2002 unique, P2003 foreign key, P2025 not found, P2034 serialization failure. */
export const isPrismaError = (error: unknown, code: "P2002" | "P2003" | "P2025" | "P2034"): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;

/**
 * Postgres serialization failure (SQLSTATE 40001). With driver adapters it surfaces as a
 * DriverAdapterError { cause: { kind: "TransactionWriteConflict", originalCode: "40001" } }.
 */
export function isSerializationFailure(error: unknown): boolean {
  if (isPrismaError(error, "P2034")) return true;
  const cause = (error as { cause?: { kind?: string; originalCode?: string } } | null)?.cause;
  return cause?.kind === "TransactionWriteConflict" || cause?.originalCode === "40001";
}
