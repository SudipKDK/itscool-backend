-- AlterTable
ALTER TABLE "User" ADD COLUMN     "lastSeenAt" TIMESTAMP(3);

-- Backfill from sign-in and session history.
UPDATE "User" u SET "lastSeenAt" = x.at
FROM (
  SELECT "userId", max(at) AS at FROM (
    SELECT "userId", "createdAt" AS at FROM "LoginEvent" WHERE success AND "userId" IS NOT NULL
    UNION ALL SELECT "userId", "createdAt" FROM "RefreshToken"
  ) t GROUP BY "userId"
) x
WHERE x."userId" = u."id";
