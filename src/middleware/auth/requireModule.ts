import type { Request, Response, NextFunction } from "express";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../utils/AppError.js";
import { ALL_MODULES, CORE_MODULES, MODULES, MODULE_IDS, type ModuleId } from "../../config/plans.config.js";

/** A school's modules from its subscription; no subscription means every module (schools predating plans). */
export function modulesFrom(subscription: { modules: string[] } | null | undefined): ModuleId[] {
  if (!subscription) return ALL_MODULES;
  const chosen = subscription.modules.filter((m): m is ModuleId => (MODULE_IDS as readonly string[]).includes(m));
  return MODULE_IDS.filter((m) => CORE_MODULES.includes(m) || chosen.includes(m));
}

export async function enabledModules(schoolId: string): Promise<ModuleId[]> {
  return modulesFrom(await prisma.schoolSubscription.findUnique({ where: { schoolId }, select: { modules: true } }));
}

/** Refuses routes of a module the school's plan doesn't include. Runs after requireSchool. */
export const requireModule = (module: ModuleId) => async (req: Request, _res: Response, next: NextFunction) => {
  try {
    if (!req.schoolId) throw new AppError("BAD_REQUEST", "School context is required", 400);
    if (!(await enabledModules(req.schoolId)).includes(module)) {
      const name = MODULES.find((m) => m.id === module)!.name;
      throw new AppError("MODULE_DISABLED", `${name} isn't part of this school's plan.`, 403);
    }
    next();
  } catch (err) {
    next(err);
  }
};
