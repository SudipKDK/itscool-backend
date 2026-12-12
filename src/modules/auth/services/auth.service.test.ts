import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as authService from './auth.service.js';
import { prisma } from '../../../lib/prisma.js';
import { generateRefreshToken, hashToken } from '../../../utils/jwt.js';

describe('Auth Service - Lifecycle Methods', () => {
  const userId = 'usr_mock_123';
  const saved = {
    findUnique: prisma.refreshToken.findUnique,
    deleteMany: prisma.refreshToken.deleteMany,
    transaction: prisma.$transaction,
    userFindUnique: prisma.user.findUnique,
  };

  beforeEach(() => {
    prisma.refreshToken.deleteMany = (async () => ({ count: 0 })) as any;
  });

  afterEach(() => {
    prisma.refreshToken.findUnique = saved.findUnique;
    prisma.refreshToken.deleteMany = saved.deleteMany;
    prisma.$transaction = saved.transaction;
    prisma.user.findUnique = saved.userFindUnique;
  });

  it('refresh fails when no token is provided', async () => {
    await assert.rejects(authService.refresh(undefined), { message: 'Refresh token is required', statusCode: 401 });
  });

  it('refresh fails when token is cryptographically invalid', async () => {
    await assert.rejects(authService.refresh('invalid.jwt.token'), {
      message: 'Invalid or expired refresh token',
      statusCode: 401,
    });
  });

  it('replaying a token rotated long ago revokes every session of the user', async () => {
    const validJwt = generateRefreshToken({ id: userId });
    prisma.refreshToken.findUnique = (async () => ({
      id: 'rt_1',
      userId,
      expiresAt: new Date(Date.now() + 86_400_000),
      revokedAt: new Date(Date.now() - 60_000),
    })) as any;
    let revokedFor: unknown = null;
    prisma.refreshToken.deleteMany = (async (args: any) => {
      revokedFor = args.where;
      return { count: 3 };
    }) as any;

    await assert.rejects(authService.refresh(validJwt), { statusCode: 401 });
    assert.deepEqual(revokedFor, { userId });
  });

  it('a replay seconds after rotation (multi-tab race) is rejected without revoking sessions', async () => {
    const validJwt = generateRefreshToken({ id: userId });
    prisma.refreshToken.findUnique = (async () => ({
      id: 'rt_1',
      userId,
      expiresAt: new Date(Date.now() + 86_400_000),
      revokedAt: new Date(Date.now() - 2_000),
    })) as any;
    prisma.refreshToken.deleteMany = (async () => assert.fail('must not revoke sessions')) as any;

    await assert.rejects(authService.refresh(validJwt), { statusCode: 401 });
  });

  it('refresh looks tokens up by hash and rotates them', async () => {
    const validJwt = generateRefreshToken({ id: userId });
    let lookedUp: unknown = null;
    prisma.refreshToken.findUnique = (async (args: any) => {
      lookedUp = args.where.token;
      return { id: 'rt_1', userId, token: hashToken(validJwt), expiresAt: new Date(Date.now() + 86_400_000), revokedAt: null };
    }) as any;
    let created: any = null;
    let seen: Date | null = null;
    prisma.$transaction = (async (fn: any) =>
      fn({
        refreshToken: {
          updateMany: async () => ({ count: 1 }),
          create: async ({ data }: any) => (created = { id: 'rt_2', ...data }),
        },
        user: { update: async ({ data }: any) => (seen = data.lastSeenAt) },
      })) as any;

    const result = await authService.refresh(validJwt);

    assert.equal(lookedUp, hashToken(validJwt));
    assert.ok((seen as unknown) instanceof Date, 'a refresh marks the user as seen');
    assert.ok(result.accessToken);
    assert.notEqual(result.refreshToken, validJwt);
    assert.equal(created.token, hashToken(result.refreshToken), 'new token is stored hashed');
  });

  it('refresh rejects when a concurrent request already consumed the token', async () => {
    const validJwt = generateRefreshToken({ id: userId });
    prisma.refreshToken.findUnique = (async () => ({
      id: 'rt_1',
      userId,
      expiresAt: new Date(Date.now() + 86_400_000),
      revokedAt: null,
    })) as any;
    prisma.$transaction = (async (fn: any) =>
      fn({ refreshToken: { updateMany: async () => ({ count: 0 }), create: async () => assert.fail('must not create') } })) as any;

    await assert.rejects(authService.refresh(validJwt), { statusCode: 401 });
  });

  it('logout deletes the hashed token', async () => {
    let where: any = null;
    prisma.refreshToken.deleteMany = (async (args: any) => {
      where = args.where;
      return { count: 1 };
    }) as any;

    await authService.logout('token_to_delete');
    assert.deepEqual(where, { token: hashToken('token_to_delete') });
  });

  it('getMe returns roles with school and permissions', async () => {
    prisma.user.findUnique = (async () => ({
      id: userId,
      email: 'user@school.org',
      createdAt: new Date('2026-01-01'),
      roles: [
        {
          id: 'ur_1',
          schoolId: 'sch_1',
          school: { id: 'sch_1', name: 'Lincoln Academy' },
          role: {
            id: 'r_admin',
            name: 'SCHOOL_ADMIN',
            permissions: [{ permission: 'student.create' }, { permission: 'student.read' }],
          },
        },
      ],
    })) as any;

    const profile = await authService.getMe(userId);

    assert.equal(profile.id, userId);
    assert.equal(profile.roles[0]?.schoolName, 'Lincoln Academy');
    assert.deepEqual(profile.roles[0]?.permissions, ['student.create', 'student.read']);
  });
});
