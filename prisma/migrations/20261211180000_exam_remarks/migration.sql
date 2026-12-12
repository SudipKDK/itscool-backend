-- CreateTable
CREATE TABLE "ExamRemark" (
    "id" TEXT NOT NULL,
    "schoolId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "remark" TEXT,
    "conduct" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExamRemark_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExamRemark_schoolId_idx" ON "ExamRemark"("schoolId");

-- CreateIndex
CREATE UNIQUE INDEX "ExamRemark_examId_studentId_key" ON "ExamRemark"("examId", "studentId");

-- AddForeignKey
ALTER TABLE "ExamRemark" ADD CONSTRAINT "ExamRemark_examId_fkey" FOREIGN KEY ("examId") REFERENCES "Exam"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExamRemark" ADD CONSTRAINT "ExamRemark_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;
