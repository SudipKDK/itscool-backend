-- Sort admission numbers the way people read them: ADM-2 before ADM-10, 9 before 10.
-- ICU numeric collation; deterministic, so the unique index and ILIKE search behave as before.
-- Prisma's schema can't express column collations, so this lives only in the migration.
CREATE COLLATION IF NOT EXISTS "numeric" (provider = icu, locale = 'und-u-kn-true');
ALTER TABLE "Student" ALTER COLUMN "admissionNumber" TYPE TEXT COLLATE "numeric";
