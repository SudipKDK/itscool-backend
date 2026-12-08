-- Guard: this migration replaces Classroom/TeacherSubjectClass with Section/ClassSubject and has no
-- data backfill. Refuse to run if any of the replaced tables hold rows.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "TimetablePeriod") OR EXISTS (SELECT 1 FROM "Classroom")
     OR EXISTS (SELECT 1 FROM "TeacherSubjectClass") THEN
    RAISE EXCEPTION 'Migration requires empty TimetablePeriod/Classroom/TeacherSubjectClass tables (no backfill). Migrate that data manually first.';
  END IF;
END $$;

-- DropForeignKey
ALTER TABLE "ClassSubject" DROP CONSTRAINT "ClassSubject_subjectId_fkey";

-- DropForeignKey
ALTER TABLE "Classroom" DROP CONSTRAINT "Classroom_academicYearId_fkey";

-- DropForeignKey
ALTER TABLE "Classroom" DROP CONSTRAINT "Classroom_schoolId_fkey";

-- DropForeignKey
ALTER TABLE "Enrollment" DROP CONSTRAINT "Enrollment_academicYearId_fkey";

-- DropForeignKey
ALTER TABLE "Enrollment" DROP CONSTRAINT "Enrollment_sectionId_fkey";

-- DropForeignKey
ALTER TABLE "Enrollment" DROP CONSTRAINT "Enrollment_studentId_fkey";

-- DropForeignKey
ALTER TABLE "Section" DROP CONSTRAINT "Section_academicYearId_fkey";

-- DropForeignKey
ALTER TABLE "Section" DROP CONSTRAINT "Section_gradeId_fkey";

-- DropForeignKey
ALTER TABLE "Student" DROP CONSTRAINT "Student_classroomId_fkey";

-- DropForeignKey
ALTER TABLE "TeacherSubjectClass" DROP CONSTRAINT "TeacherSubjectClass_classroomId_fkey";

-- DropForeignKey
ALTER TABLE "TeacherSubjectClass" DROP CONSTRAINT "TeacherSubjectClass_schoolId_fkey";

-- DropForeignKey
ALTER TABLE "TeacherSubjectClass" DROP CONSTRAINT "TeacherSubjectClass_subjectId_fkey";

-- DropForeignKey
ALTER TABLE "TeacherSubjectClass" DROP CONSTRAINT "TeacherSubjectClass_teacherId_fkey";

-- DropForeignKey
ALTER TABLE "TimetablePeriod" DROP CONSTRAINT "TimetablePeriod_classroomId_fkey";

-- DropForeignKey
ALTER TABLE "TimetablePeriod" DROP CONSTRAINT "TimetablePeriod_subjectId_fkey";

-- DropForeignKey
ALTER TABLE "TimetablePeriod" DROP CONSTRAINT "TimetablePeriod_teacherId_fkey";

-- DropForeignKey
ALTER TABLE "UserRole" DROP CONSTRAINT "UserRole_schoolId_fkey";

-- DropIndex
DROP INDEX "Enrollment_academicYearId_idx";

-- DropIndex
DROP INDEX "Enrollment_schoolId_idx";

-- DropIndex
DROP INDEX "Enrollment_sectionId_idx";

-- DropIndex
DROP INDEX "Guardian_schoolId_idx";

-- DropIndex
DROP INDEX "Guardian_userId_key";

-- DropIndex
DROP INDEX "Section_academicYearId_idx";

-- DropIndex
DROP INDEX "Section_schoolId_idx";

-- DropIndex
DROP INDEX "Student_classroomId_idx";

-- DropIndex
DROP INDEX "Student_schoolId_idx";

-- DropIndex
DROP INDEX "Student_userId_key";

-- DropIndex
DROP INDEX "TimetablePeriod_classroomId_idx";

-- DropIndex
DROP INDEX "TimetablePeriod_schoolId_classroomId_dayOfWeek_startTime_key";

-- DropIndex
DROP INDEX "TimetablePeriod_schoolId_idx";

-- DropIndex
DROP INDEX "TimetablePeriod_schoolId_teacherId_dayOfWeek_startTime_key";

-- DropIndex
DROP INDEX "TimetablePeriod_teacherId_idx";

-- AlterTable
ALTER TABLE "Student" DROP COLUMN "classroomId";

-- AlterTable
ALTER TABLE "Teacher" ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "TimetablePeriod" DROP COLUMN "classroomId",
DROP COLUMN "subjectId",
DROP COLUMN "teacherId",
ADD COLUMN     "classSubjectId" TEXT NOT NULL,
ADD COLUMN     "periodId" TEXT,
ADD COLUMN     "roomId" TEXT,
ADD COLUMN     "sectionId" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "UserRole" ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- DropTable
DROP TABLE "Classroom";

-- DropTable
DROP TABLE "TeacherSubjectClass";

-- CreateIndex
CREATE INDEX "Enrollment_schoolId_academicYearId_idx" ON "Enrollment"("schoolId", "academicYearId");

-- CreateIndex
CREATE INDEX "Enrollment_sectionId_status_idx" ON "Enrollment"("sectionId", "status");

-- CreateIndex
CREATE INDEX "Guardian_schoolId_lastName_firstName_idx" ON "Guardian"("schoolId", "lastName", "firstName");

-- CreateIndex
CREATE UNIQUE INDEX "Guardian_schoolId_userId_key" ON "Guardian"("schoolId", "userId");

-- CreateIndex
CREATE INDEX "RefreshToken_userId_idx" ON "RefreshToken"("userId");

-- CreateIndex
CREATE INDEX "Section_schoolId_academicYearId_idx" ON "Section"("schoolId", "academicYearId");

-- CreateIndex
CREATE INDEX "Section_classTeacherId_idx" ON "Section"("classTeacherId");

-- CreateIndex
CREATE INDEX "Student_schoolId_status_idx" ON "Student"("schoolId", "status");

-- CreateIndex
CREATE INDEX "Student_schoolId_lastName_firstName_idx" ON "Student"("schoolId", "lastName", "firstName");

-- CreateIndex
CREATE UNIQUE INDEX "Student_schoolId_userId_key" ON "Student"("schoolId", "userId");

-- CreateIndex
CREATE INDEX "TimetablePeriod_schoolId_dayOfWeek_idx" ON "TimetablePeriod"("schoolId", "dayOfWeek");

-- CreateIndex
CREATE INDEX "TimetablePeriod_sectionId_dayOfWeek_idx" ON "TimetablePeriod"("sectionId", "dayOfWeek");

-- CreateIndex
CREATE INDEX "TimetablePeriod_classSubjectId_idx" ON "TimetablePeriod"("classSubjectId");

-- CreateIndex
CREATE INDEX "TimetablePeriod_roomId_dayOfWeek_idx" ON "TimetablePeriod"("roomId", "dayOfWeek");

-- CreateIndex
CREATE INDEX "UserRole_userId_schoolId_idx" ON "UserRole"("userId", "schoolId");

-- CreateIndex
CREATE INDEX "UserRole_schoolId_idx" ON "UserRole"("schoolId");

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimetablePeriod" ADD CONSTRAINT "TimetablePeriod_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimetablePeriod" ADD CONSTRAINT "TimetablePeriod_classSubjectId_fkey" FOREIGN KEY ("classSubjectId") REFERENCES "ClassSubject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimetablePeriod" ADD CONSTRAINT "TimetablePeriod_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimetablePeriod" ADD CONSTRAINT "TimetablePeriod_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "Period"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Section" ADD CONSTRAINT "Section_gradeId_fkey" FOREIGN KEY ("gradeId") REFERENCES "Grade"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Section" ADD CONSTRAINT "Section_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassSubject" ADD CONSTRAINT "ClassSubject_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

