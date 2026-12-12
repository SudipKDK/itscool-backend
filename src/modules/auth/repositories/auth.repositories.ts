/**
 * Auth Repository — the only place in the auth module that talks to Prisma.
 * Refresh tokens are always passed in already hashed (see utils/jwt.hashToken).
 */

import { prisma } from "../../../lib/prisma.js";
import type { User, RefreshToken } from "../../../generated/prisma/client.js";

// ─── Users ────────────────────────────────────────────────────────────────────

export async function findUserByEmail(email: string): Promise<User | null> {
  return prisma.user.findUnique({ where: { email } });
}

export async function findUserById(id: string): Promise<User | null> {
  return prisma.user.findUnique({ where: { id } });
}

/** User with roles, schools and permissions (powers /auth/me). */
export async function findUserWithRoles(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      createdAt: true,
      emailVerifiedAt: true,
      roles: {
        select: {
          id: true,
          schoolId: true,
          school: { select: { id: true, name: true, suspendedAt: true, brandColor: true, logoUpdatedAt: true, subscription: { select: { modules: true } } } },
          role: {
            select: {
              id: true,
              name: true,
              permissions: { select: { permission: true } },
            },
          },
        },
      },
    },
  });
}

export async function createUser(data: { email: string; passwordHash: string }): Promise<User> {
  return prisma.user.create({ data });
}

export async function updatePasswordAndRevokeSessions(userId: string, passwordHash: string): Promise<void> {
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
    prisma.refreshToken.deleteMany({ where: { userId } }),
  ]);
}

// ─── Refresh Tokens ───────────────────────────────────────────────────────────

export async function createRefreshToken(data: {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}): Promise<RefreshToken> {
  // A new session (sign-in or sign-up) also marks the user as seen.
  const [token] = await prisma.$transaction([
    prisma.refreshToken.create({ data: { userId: data.userId, token: data.tokenHash, expiresAt: data.expiresAt } }),
    prisma.user.update({ where: { id: data.userId }, data: { lastSeenAt: new Date() } }),
  ]);
  return token;
}

export async function findRefreshToken(tokenHash: string): Promise<RefreshToken | null> {
  return prisma.refreshToken.findUnique({ where: { token: tokenHash } });
}

export async function deleteRefreshToken(tokenHash: string): Promise<void> {
  await prisma.refreshToken.deleteMany({ where: { token: tokenHash } });
}

export async function deleteAllUserRefreshTokens(userId: string): Promise<void> {
  await prisma.refreshToken.deleteMany({ where: { userId } });
}

export async function deleteExpiredRefreshTokens(userId: string): Promise<void> {
  await prisma.refreshToken.deleteMany({ where: { userId, expiresAt: { lt: new Date() } } });
}

/**
 * Atomically retire the old token (mark revokedAt) and issue the new one. Returns null if the
 * old token was already retired (a concurrent refresh won the race), so the caller rejects it.
 * Retired tokens are kept until they expire so later replays can be recognised as theft.
 */
export async function rotateRefreshToken(
  oldTokenHash: string,
  next: { userId: string; tokenHash: string; expiresAt: Date }
): Promise<RefreshToken | null> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.refreshToken.updateMany({
      where: { token: oldTokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count === 0) return null;
    await tx.user.update({ where: { id: next.userId }, data: { lastSeenAt: new Date() } }); // each page load refreshes
    return tx.refreshToken.create({
      data: { userId: next.userId, token: next.tokenHash, expiresAt: next.expiresAt },
    });
  });
}
