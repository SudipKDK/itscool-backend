import type { CookieOptions, Request, Response } from 'express';
import { catchAsync } from '../../../utils/catchAsync.utils.js';
import { send } from '../../../utils/response.js';
import { daysToMs, REFRESH_TOKEN_TTL_DAYS } from '../../../utils/jwt.js';
import * as authService from '../services/auth.service.js';
import { env } from '../../../config/env.js';

const REFRESH_COOKIE = 'refreshToken';

// Scoped to the auth routes so the refresh token is never sent with ordinary API calls.
const cookieOptions: CookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'strict',
  path: '/api/v1/auth',
};

const setRefreshCookie = (res: Response, token: string) =>
  res.cookie(REFRESH_COOKIE, token, { ...cookieOptions, maxAge: daysToMs(REFRESH_TOKEN_TTL_DAYS) });

// Cookie for browsers; body field for non-browser clients (mobile, CLI).
const readRefreshToken = (req: Request): string | undefined => {
  const fromCookie = req.cookies?.[REFRESH_COOKIE];
  if (typeof fromCookie === 'string' && fromCookie) return fromCookie;
  const fromBody = req.body?.refreshToken;
  return typeof fromBody === 'string' && fromBody ? fromBody : undefined;
};

export const registerHandler = catchAsync(async (req: Request, res: Response) => {
  const result = await authService.register(req.body);
  setRefreshCookie(res, result.tokens.refreshToken);
  send(res, { user: result.user, accessToken: result.tokens.accessToken }, 201);
});

export const loginHandler = catchAsync(async (req: Request, res: Response) => {
  const result = await authService.login(req.body);
  setRefreshCookie(res, result.tokens.refreshToken);
  send(res, { user: result.user, accessToken: result.tokens.accessToken });
});

export const refreshHandler = catchAsync(async (req: Request, res: Response) => {
  const tokens = await authService.refresh(readRefreshToken(req));
  setRefreshCookie(res, tokens.refreshToken);
  send(res, { accessToken: tokens.accessToken });
});

export const logoutHandler = catchAsync(async (req: Request, res: Response) => {
  await authService.logout(readRefreshToken(req));
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
  send(res, { message: 'Logged out successfully' });
});

export const logoutAllHandler = catchAsync(async (req: Request, res: Response) => {
  await authService.logoutAll(req.user!.id);
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
  send(res, { message: 'Logged out from all devices' });
});

export const changePasswordHandler = catchAsync(async (req: Request, res: Response) => {
  await authService.changePassword(req.user!.id, req.body);
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
  send(res, { message: 'Password changed. Please log in again.' });
});

export const getMeHandler = catchAsync(async (req: Request, res: Response) => {
  send(res, await authService.getMe(req.user!.id));
});
