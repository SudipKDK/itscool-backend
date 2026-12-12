-- Class teachers can post notices to their own class (the service enforces the scope).
-- Granted here so existing schools get it without re-running the seed.
INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", p.permission
FROM "Role" r
CROSS JOIN (VALUES ('announcement.create'), ('announcement.update'), ('announcement.delete')) AS p(permission)
WHERE r."name" = 'TEACHER' AND r."schoolId" IS NOT NULL
ON CONFLICT ("roleId", "permission") DO NOTHING;
