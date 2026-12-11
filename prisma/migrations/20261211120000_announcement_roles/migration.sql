-- AlterTable
ALTER TABLE "Announcement" ADD COLUMN     "roles" TEXT[] DEFAULT ARRAY[]::TEXT[];
