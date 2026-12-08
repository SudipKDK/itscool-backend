import { AppError } from "./AppError.js";

type ScopedFinder = {
  findFirst(args: { where: { id: string; schoolId: string }; select: { id: true } }): PromiseLike<{ id: string } | null>;
};

/**
 * Guard for IDs that come from the client and point at other records: they must exist
 * IN THIS SCHOOL, otherwise a user could link their data to another tenant's rows.
 */
export async function assertInSchool(model: ScopedFinder, schoolId: string, id: string, label: string): Promise<void> {
  const found = await model.findFirst({ where: { id, schoolId }, select: { id: true } });
  if (!found) throw new AppError("NOT_FOUND", `${label} not found.`, 404);
}
