-- AlterTable
ALTER TABLE "Claim" ADD COLUMN     "checkKey" TEXT,
ADD COLUMN     "checkedAt" TIMESTAMP(3),
ADD COLUMN     "suggestedCorrection" TEXT;

-- AlterTable
ALTER TABLE "Episode" ADD COLUMN     "approvedScriptVersionId" TEXT;

-- AlterTable
ALTER TABLE "ScriptVersion" ADD COLUMN     "parentVersionId" TEXT,
ADD COLUMN     "stageRunId" TEXT;

-- AlterTable
ALTER TABLE "Source" ADD COLUMN     "stageRunId" TEXT;

-- AlterTable
ALTER TABLE "TopicCandidate" ADD COLUMN     "cik" TEXT,
ADD COLUMN     "rejectReason" TEXT,
ADD COLUMN     "stageRunId" TEXT,
ADD COLUMN     "ticker" TEXT;

-- CreateIndex
CREATE INDEX "Claim_checkKey_idx" ON "Claim"("checkKey");

-- CreateIndex
CREATE INDEX "Source_stageRunId_idx" ON "Source"("stageRunId");

-- CreateIndex
CREATE INDEX "TopicCandidate_stageRunId_idx" ON "TopicCandidate"("stageRunId");
