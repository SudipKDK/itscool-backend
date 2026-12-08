-- DropIndex
DROP INDEX "Assignment_schoolId_idx";

-- CreateIndex
CREATE INDEX "Assignment_schoolId_dueAt_idx" ON "Assignment"("schoolId", "dueAt");

-- CreateIndex
CREATE INDEX "Invoice_schoolId_issuedAt_idx" ON "Invoice"("schoolId", "issuedAt");
