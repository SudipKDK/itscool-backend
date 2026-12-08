import type { Request, Response, NextFunction } from "express";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../utils/AppError.js";

export const SUPER_ADMIN = "SUPER_ADMIN";

/**
 * Platform operators: the global SUPER_ADMIN role (schoolId null). Granted only from the server
 * command line (npm run super-admin), never through the API. Runs after requireAuth.
 * 404 rather than 403, so the platform endpoints don't advertise themselves to other users.
 */
export const requireSuperAdmin = async (req: Request, _res: Response, next: NextFunction) => {
  try {
    const grant = await prisma.userRole.findFirst({
      where: { userId: req.user!.id, schoolId: null, role: { name: SUPER_ADMIN, schoolId: null } },
      select: { id: true },
    });
    if (!grant) throw new AppError("NOT_FOUND", "Not found", 404);
    next();
  } catch (err) {
    next(err);
  }
};
