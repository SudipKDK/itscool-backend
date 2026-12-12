/**
 * Password reset, email verification, login history and per-account lockout.
 *
 * - Reset/verify tokens: 256-bit random, only their SHA-256 stored, single use (claimed atomically),
 *   short-lived; issuing a new one voids older unused ones of the same kind.
 * - Reset requests answer identically whether or not the email exists, and the email is sent
 *   after the response, so neither the body nor the timing reveals who has an account.
 * - Lockout: too many failed logins for one email within a window blocks that email for the
 *   window, whatever IP the attempts came from (the IP limiter alone misses distributed guessing).
 */
import { randomBytes } from "node:crypto";
import { prisma } from "../../../lib/prisma.js";
import { sendMail } from "../../../lib/mailer.js";
import { getRequestContext } from "../../../lib/requestContext.js";
import { env } from "../../../config/env.js";
import { logger } from "../../../config/logger/logger.js";
import { AppError } from "../../../utils/AppError.js";
import { hashToken } from "../../../utils/jwt.js";
import { hashPassword } from "../../../utils/password.js";
import { updatePasswordAndRevokeSessions } from "../repositories/auth.repositories.js";
import type { AuthTokenPurpose } from "../../../generated/prisma/client.js";

export const RESET_TTL_MS = 30 * 60_000;
export const VERIFY_TTL_MS = 24 * 60 * 60_000;
export const LOCKOUT_WINDOW_MS = 15 * 60_000;
export const LOCKOUT_FAILURES = 10;

// ─── Tokens ──────────────────────────────────────────────────────────────────

async function issueToken(userId: string, purpose: AuthTokenPurpose, ttlMs: number): Promise<string> {
  const raw = randomBytes(32).toString("base64url");
  await prisma.$transaction([
    prisma.authToken.deleteMany({ where: { userId, purpose, usedAt: null } }), // only the newest link works
    prisma.authToken.create({ data: { userId, purpose, tokenHash: hashToken(raw), expiresAt: new Date(Date.now() + ttlMs) } }),
  ]);
  return raw;
}

const INVALID_LINK = () => new AppError("INVALID_TOKEN", "This link is invalid or has expired. Request a new one.", 400);

/** Claim a token exactly once: the conditional update means two concurrent uses can't both win. */
async function consumeToken(raw: string, purpose: AuthTokenPurpose): Promise<string> {
  const token = await prisma.authToken.findUnique({ where: { tokenHash: hashToken(raw) } });
  if (!token || token.purpose !== purpose || token.usedAt || token.expiresAt.getTime() < Date.now()) throw INVALID_LINK();
  const { count } = await prisma.authToken.updateMany({ where: { id: token.id, usedAt: null }, data: { usedAt: new Date() } });
  if (count !== 1) throw INVALID_LINK();
  return token.userId;
}

/** Fire-and-forget: the response never waits on (or reveals anything through) the mail server. */
function sendLater(to: string, subject: string, text: string) {
  void sendMail(to, subject, text).catch((err: unknown) => logger.error({ err, subject }, "account email failed"));
}

// ─── Password reset ──────────────────────────────────────────────────────────

export async function requestPasswordReset(email: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true } });
  if (!user) return; // same answer either way; nothing is sent
  // Not awaited: the token write would otherwise make known emails answer measurably slower.
  void issueToken(user.id, "PASSWORD_RESET", RESET_TTL_MS)
    .then((raw) =>
      sendLater(
        user.email,
        "Reset your password",
        `Someone asked to reset the password for this account.\n\nTo choose a new password, open this link within 30 minutes:\n${env.APP_URL}/reset-password?token=${raw}\n\nIf it wasn't you, ignore this email: your password stays the same.`
      )
    )
    .catch((err: unknown) => logger.error({ err }, "password reset token failed"));
}

/** Sets the new password, signs out every device, and counts as proof of the email address. */
export async function resetPassword(raw: string, newPassword: string): Promise<void> {
  const userId = await consumeToken(raw, "PASSWORD_RESET");
  await updatePasswordAndRevokeSessions(userId, await hashPassword(newPassword));
  await prisma.user.updateMany({ where: { id: userId, emailVerifiedAt: null }, data: { emailVerifiedAt: new Date() } });
  // A success event ends the lockout (isLocked counts failures after the last success).
  // The password is already changed and the token spent: a failure here must not report the reset as failed.
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (user) await recordLogin({ email: user.email, userId, success: true, reason: "password_reset" });
  } catch (err) {
    logger.error({ err, userId }, "could not record password reset as a login; lockout may persist until the window ends");
  }
}

// ─── Email verification ──────────────────────────────────────────────────────

export async function sendVerification(userId: string): Promise<{ alreadyVerified: boolean }> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, emailVerifiedAt: true } });
  if (!user) throw new AppError("NOT_FOUND", "User not found", 404);
  if (user.emailVerifiedAt) return { alreadyVerified: true };
  const raw = await issueToken(userId, "EMAIL_VERIFY", VERIFY_TTL_MS);
  sendLater(user.email, "Confirm your email address", `Confirm this is your email address by opening this link within 24 hours:\n${env.APP_URL}/verify-email?token=${raw}\n\nIf you didn't create an account, ignore this email.`);
  return { alreadyVerified: false };
}

export async function verifyEmail(raw: string): Promise<void> {
  const userId = await consumeToken(raw, "EMAIL_VERIFY");
  await prisma.user.updateMany({ where: { id: userId, emailVerifiedAt: null }, data: { emailVerifiedAt: new Date() } });
}

/**
 * The account to give school access to (member, teacher, guardian, student, school admin). Its email
 * must be confirmed: anyone can register an address they don't own and wait for it to be invited.
 */
export async function confirmedUser(where: { email: string } | { id: string }): Promise<{ id: string; email: string }> {
  const user = await prisma.user.findUnique({ where, select: { id: true, email: true, emailVerifiedAt: true } });
  if (!user) throw new AppError("NOT_FOUND", `No account found${"email" in where ? ` for ${where.email}` : ""}. They must register first.`, 404);
  if (!user.emailVerifiedAt) {
    // Name the address only if the caller gave it: looking up by id mustn't reveal someone's email.
    throw new AppError("EMAIL_NOT_VERIFIED", `${"email" in where ? where.email : "This account"} hasn't confirmed their email address yet. Ask them to open the confirmation link we emailed them, then try again.`, 409);
  }
  return { id: user.id, email: user.email };
}

// ─── Logins ──────────────────────────────────────────────────────────────────

export async function recordLogin(e: { email: string; userId: string | null; success: boolean; reason?: string }): Promise<void> {
  const ctx = getRequestContext();
  await prisma.loginEvent.create({
    data: { email: e.email, userId: e.userId, success: e.success, reason: e.reason ?? null, ipAddress: ctx.ipAddress ?? null, userAgent: ctx.userAgent?.slice(0, 300) ?? null },
  });
}

/**
 * Locked while the window holds LOCKOUT_FAILURES failures with no success after them.
 * shortcut: lockout can be triggered by anyone who knows the email (a deliberate trade-off against
 * credential stuffing); it lifts by itself after the window, and a password reset still works.
 */
export async function isLocked(email: string): Promise<boolean> {
  const since = new Date(Date.now() - LOCKOUT_WINDOW_MS);
  const lastSuccess = await prisma.loginEvent.findFirst({ where: { email, success: true, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  const failures = await prisma.loginEvent.count({
    where: { email, success: false, reason: { not: "locked" }, createdAt: { gte: lastSuccess?.createdAt ?? since } },
  });
  return failures >= LOCKOUT_FAILURES;
}

export const loginHistory = (userId: string) =>
  prisma.loginEvent.findMany({
    where: { userId },
    select: { success: true, reason: true, ipAddress: true, userAgent: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
