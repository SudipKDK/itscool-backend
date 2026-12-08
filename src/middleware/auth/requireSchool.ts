import type { Request, Response, NextFunction } from 'express';
import { AppError } from '../../utils/AppError.js';

const ID_PATTERN = /^[a-z0-9]{1,64}$/i;

/**
 * Tenant Context Middleware (Which school are you operating on?)
 *
 * Only sets the CONTEXT from the x-school-id header. Membership/permission in that
 * school is enforced by `authorize`, which every tenant route must use.
 */
export const requireSchool = (req: Request, _res: Response, next: NextFunction) => {
  const schoolId = req.headers['x-school-id'];

  if (typeof schoolId !== 'string' || !ID_PATTERN.test(schoolId)) {
    return next(
      new AppError(
        'BAD_REQUEST',
        'Missing or invalid x-school-id header. You must specify which school you are accessing.',
        400
      )
    );
  }

  req.schoolId = schoolId;
  next();
};
