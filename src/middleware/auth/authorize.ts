import type { Request, Response, NextFunction } from "express";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../utils/AppError.js";
import type { PermissionString } from "../../config/permissions.config.js";

/**
 * Tenant-aware RBAC (Are you allowed to do this HERE?). Runs after requireAuth + requireSchool.
 *
 * Roles are looked up for this user AT THIS SCHOOL only, so an admin of School A who is a
 * guardian at School B gets no admin powers in B. A single indexed EXISTS-style query.
 */
/** Does the user hold `permission` through any of their roles at this school? (Also for ABAC in services.) */
export async function hasPermission(schoolId: string, userId: string, permission: PermissionString): Promise<boolean> {
  // A suspended school grants nothing, so every authorize() and service-level check refuses it.
  const grant = await prisma.rolePermission.findFirst({
    where: { permission, role: { schoolId, school: { suspendedAt: null }, users: { some: { userId, schoolId } } } },
    select: { id: true },
  });
  return !!grant;
}

export const authorize = (required: PermissionString) => {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.id;
      if (!userId) throw new AppError("UNAUTHENTICATED", "Not authenticated", 401);

      const schoolId = req.schoolId;
      if (!schoolId) throw new AppError("BAD_REQUEST", "School context is required", 400);

      if (!(await hasPermission(schoolId, userId, required))) {
        // Only on refusal: say why. A school you have no role in reads the same whether or not it exists.
        const school = await prisma.school.findUnique({
          where: { id: schoolId },
          select: { suspendedAt: true, users: { where: { userId }, select: { id: true }, take: 1 } },
        });
        if (!school?.users.length) throw new AppError("FORBIDDEN", "You are not a member of this school.", 403);
        if (school.suspendedAt) throw new AppError("SCHOOL_SUSPENDED", "This school's account is suspended. Contact the platform administrator.", 403);
        throw new AppError("FORBIDDEN", `Missing permission: ${required}`, 403);
      }

      next();
    } catch (err) {
      next(err);
    }
  };
};
