import type { Request, Response, NextFunction } from 'express';
import { AppError } from '../../utils/AppError.js';
import { verifyAccessToken } from '../../utils/jwt.js';
import { setContextUser } from '../../lib/requestContext.js';

/**
 * Authentication Middleware (Who are you?)
 * Verifies the Bearer access token and attaches the user id to the request.
 */
export const requireAuth = (req: Request, _res: Response, next: NextFunction) => {
  const [scheme, token] = req.headers.authorization?.split(' ') ?? [];
  if (scheme !== 'Bearer' || !token) {
    return next(new AppError('UNAUTHENTICATED', 'Missing or invalid authorization header', 401));
  }

  try {
    const payload = verifyAccessToken(token);
    req.user = { id: payload.id };
    setContextUser(payload.id);
    next();
  } catch {
    next(new AppError('UNAUTHENTICATED', 'Invalid or expired access token', 401));
  }
};
