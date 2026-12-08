import { AppError } from '../../../utils/AppError.js';
import * as authRepo from '../repositories/auth.repositories.js';
import {
  daysToMs,
  generateAccessToken,
  generateRefreshToken,
  hashToken,
  REFRESH_TOKEN_TTL_DAYS,
  verifyRefreshToken,
} from '../../../utils/jwt.js';
import { burnPasswordCheck, hashPassword, verifyPassword } from '../../../utils/password.js';
import type { RegisterInput, LoginInput, ChangePasswordInput } from '../validators/auth.validator.js';
import type { AuthResult, TokenPair, UserProfileResponse } from '../types/auth.types.js';
import { isLocked, recordLogin, sendVerification, LOCKOUT_WINDOW_MS } from './accountSecurity.service.js';
import { modulesFrom } from '../../../middleware/auth/requireModule.js';

const REUSE_GRACE_MS = 30_000;

const INVALID_CREDENTIALS = () => new AppError('UNAUTHORIZED', 'Invalid email or password', 401);

async function issueTokens(userId: string): Promise<TokenPair> {
  const accessToken = generateAccessToken({ id: userId });
  const refreshToken = generateRefreshToken({ id: userId });
  await authRepo.createRefreshToken({
    userId,
    tokenHash: hashToken(refreshToken),
    expiresAt: new Date(Date.now() + daysToMs(REFRESH_TOKEN_TTL_DAYS)),
  });
  return { accessToken, refreshToken };
}

export async function register(input: RegisterInput): Promise<AuthResult> {
  const existingUser = await authRepo.findUserByEmail(input.email);
  // shortcut: 409 reveals that the email exists (rate-limited only); a generic response needs email verification, add it with that flow.
  if (existingUser) {
    throw new AppError('USER_EXISTS', 'Email is already registered', 409);
  }

  // A concurrent duplicate insert hits the unique index and is mapped to 409 by errorHandler.
  const user = await authRepo.createUser({
    email: input.email,
    passwordHash: await hashPassword(input.password),
  });
  await sendVerification(user.id); // the email itself goes out after the response

  return {
    user: { id: user.id, email: user.email, createdAt: user.createdAt },
    tokens: await issueTokens(user.id),
  };
}

export async function login(input: LoginInput): Promise<AuthResult> {
  // Lockout is keyed by email whether or not an account exists, so it reveals nothing either.
  if (await isLocked(input.email)) {
    await burnPasswordCheck(input.password);
    await recordLogin({ email: input.email, userId: null, success: false, reason: 'locked' });
    throw new AppError('ACCOUNT_LOCKED', `Too many failed sign-in attempts. Try again in ${LOCKOUT_WINDOW_MS / 60_000} minutes, or reset your password.`, 429);
  }

  const user = await authRepo.findUserByEmail(input.email);
  if (!user) {
    await burnPasswordCheck(input.password); // same cost as a real check: no email enumeration by timing
    await recordLogin({ email: input.email, userId: null, success: false, reason: 'unknown_email' });
    throw INVALID_CREDENTIALS();
  }

  if (!(await verifyPassword(input.password, user.passwordHash))) {
    await recordLogin({ email: input.email, userId: user.id, success: false, reason: 'bad_password' });
    throw INVALID_CREDENTIALS();
  }
  await recordLogin({ email: input.email, userId: user.id, success: true });

  await authRepo.deleteExpiredRefreshTokens(user.id);

  return {
    user: { id: user.id, email: user.email, createdAt: user.createdAt },
    tokens: await issueTokens(user.id),
  };
}

export async function refresh(rawToken?: string): Promise<TokenPair> {
  if (!rawToken) {
    throw new AppError('UNAUTHORIZED', 'Refresh token is required', 401);
  }

  let payload;
  try {
    payload = verifyRefreshToken(rawToken);
  } catch {
    throw new AppError('UNAUTHORIZED', 'Invalid or expired refresh token', 401);
  }

  const tokenHash = hashToken(rawToken);
  const storedToken = await authRepo.findRefreshToken(tokenHash);

  if (!storedToken || storedToken.userId !== payload.id) {
    throw new AppError('UNAUTHORIZED', 'Refresh token has been revoked or is invalid', 401);
  }

  if (storedToken.revokedAt) {
    // Several tabs share one cookie jar and may refresh at once: a replay moments after rotation
    // is a race, not theft (the client retries with the new cookie). Later replays of a rotated
    // token mean it leaked: revoke every session (OWASP refresh-token reuse detection).
    if (Date.now() - storedToken.revokedAt.getTime() > REUSE_GRACE_MS) {
      await authRepo.deleteAllUserRefreshTokens(storedToken.userId);
    }
    throw new AppError('UNAUTHORIZED', 'Refresh token has been revoked or is invalid', 401);
  }

  if (new Date() > storedToken.expiresAt) {
    await authRepo.deleteRefreshToken(tokenHash);
    throw new AppError('UNAUTHORIZED', 'Refresh token has expired', 401);
  }

  const accessToken = generateAccessToken({ id: storedToken.userId });
  const refreshToken = generateRefreshToken({ id: storedToken.userId });

  const rotated = await authRepo.rotateRefreshToken(tokenHash, {
    userId: storedToken.userId,
    tokenHash: hashToken(refreshToken),
    expiresAt: new Date(Date.now() + daysToMs(REFRESH_TOKEN_TTL_DAYS)),
  });
  if (!rotated) {
    throw new AppError('UNAUTHORIZED', 'Refresh token has been revoked or is invalid', 401);
  }

  return { accessToken, refreshToken };
}

export async function logout(rawToken?: string): Promise<void> {
  if (!rawToken) return;
  await authRepo.deleteRefreshToken(hashToken(rawToken));
}

export async function logoutAll(userId: string): Promise<void> {
  await authRepo.deleteAllUserRefreshTokens(userId);
}

export async function changePassword(userId: string, input: ChangePasswordInput): Promise<void> {
  const user = await authRepo.findUserById(userId);
  if (!user || !(await verifyPassword(input.currentPassword, user.passwordHash))) {
    throw new AppError('UNAUTHORIZED', 'Current password is incorrect', 401);
  }
  await authRepo.updatePasswordAndRevokeSessions(userId, await hashPassword(input.newPassword));
}

export async function getMe(userId: string): Promise<UserProfileResponse> {
  const user = await authRepo.findUserWithRoles(userId);
  if (!user) {
    throw new AppError('NOT_FOUND', 'User not found', 404);
  }

  return {
    id: user.id,
    email: user.email,
    createdAt: user.createdAt,
    emailVerified: user.emailVerifiedAt !== null,
    roles: user.roles.map((r) => ({
      role: r.role.name,
      schoolId: r.schoolId,
      schoolName: r.school?.name ?? null,
      schoolSuspended: !!r.school?.suspendedAt,
      schoolBrandColor: r.school?.brandColor ?? null,
      schoolLogoVersion: r.school?.logoUpdatedAt?.getTime() ?? null,
      schoolModules: r.school ? modulesFrom(r.school.subscription) : null,
      permissions: r.role.permissions.map((p) => p.permission),
    })),
  };
}
