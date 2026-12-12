-- CreateEnum
CREATE TYPE "SubmissionKind" AS ENUM ('ONLINE', 'PAPER', 'MISSING');

-- AlterTable
ALTER TABLE "AssignmentSubmission" ADD COLUMN     "kind" "SubmissionKind" NOT NULL DEFAULT 'ONLINE';
