-- GET /admissions now needs admission.list (was student.list, which teachers have).
-- Grant it to every existing school's admin role so a deploy without `npm run seed` doesn't lock admins out.
INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", 'admission.list'
FROM "Role" r
WHERE r."name" = 'SCHOOL_ADMIN' AND r."schoolId" IS NOT NULL
ON CONFLICT ("roleId", "permission") DO NOTHING;
