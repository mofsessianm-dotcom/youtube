-- CreateEnum
CREATE TYPE "EpisodeStatus" AS ENUM ('created', 'topic_discover_running', 'topic_discover_failed', 'topic_score_running', 'topic_score_failed', 'awaiting_topic_approval', 'research_plan_running', 'research_plan_failed', 'research_collect_running', 'research_collect_failed', 'script_draft_running', 'script_draft_failed', 'script_factcheck_running', 'script_factcheck_failed', 'script_revise_running', 'script_revise_failed', 'script_lint_running', 'script_lint_failed', 'awaiting_script_approval', 'scenes_plan_running', 'scenes_plan_failed', 'voice_generate_running', 'voice_generate_failed', 'visuals_plan_running', 'visuals_plan_failed', 'visuals_generate_running', 'visuals_generate_failed', 'render_assemble_running', 'render_assemble_failed', 'packaging_generate_running', 'packaging_generate_failed', 'shorts_cut_running', 'shorts_cut_failed', 'qa_run_running', 'qa_run_failed', 'awaiting_final_approval', 'publish_upload_running', 'publish_upload_failed', 'selftest_a_running', 'selftest_a_failed', 'selftest_b_running', 'selftest_b_failed', 'selftest_c_running', 'selftest_c_failed', 'paused_budget', 'completed', 'published', 'rejected', 'canceled');

-- CreateEnum
CREATE TYPE "TopicStatus" AS ENUM ('candidate', 'shortlisted', 'picked', 'rejected');

-- CreateEnum
CREATE TYPE "SourceKind" AS ENUM ('sec_filing', 'court_record', 'company_statement', 'official_data', 'trade_press', 'news', 'other');

-- CreateEnum
CREATE TYPE "ScriptAuthor" AS ENUM ('ai', 'human');

-- CreateEnum
CREATE TYPE "ScriptStatus" AS ENUM ('draft', 'in_review', 'approved', 'rejected', 'superseded');

-- CreateEnum
CREATE TYPE "ClaimType" AS ENUM ('number', 'date', 'name', 'allegation', 'quote', 'general');

-- CreateEnum
CREATE TYPE "ClaimVerdict" AS ENUM ('unverified', 'supported', 'partial', 'contradicted', 'insufficient');

-- CreateEnum
CREATE TYPE "ApprovalGate" AS ENUM ('topic', 'script', 'final');

-- CreateEnum
CREATE TYPE "ApprovalDecision" AS ENUM ('approved', 'changes_requested', 'rejected');

-- CreateEnum
CREATE TYPE "StageRunStatus" AS ENUM ('queued', 'running', 'succeeded', 'failed', 'paused_budget', 'canceled', 'awaiting_approval');

-- CreateTable
CREATE TABLE "Episode" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "workingTitle" TEXT NOT NULL,
    "company" TEXT,
    "status" "EpisodeStatus" NOT NULL DEFAULT 'created',
    "pipeline" TEXT NOT NULL DEFAULT 'main',
    "params" JSONB NOT NULL DEFAULT '{}',
    "targetMinutes" INTEGER NOT NULL DEFAULT 11,
    "costCapUsd" DECIMAL(12,4) NOT NULL DEFAULT 10,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Episode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TopicCandidate" (
    "id" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "angle" TEXT NOT NULL,
    "decisiveMoment" TEXT NOT NULL,
    "logline" TEXT NOT NULL,
    "demandScore" DOUBLE PRECISION,
    "gapScore" DOUBLE PRECISION,
    "sourceabilityScore" DOUBLE PRECISION,
    "storyScore" DOUBLE PRECISION,
    "evergreenScore" DOUBLE PRECISION,
    "totalScore" DOUBLE PRECISION,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "status" "TopicStatus" NOT NULL DEFAULT 'candidate',
    "episodeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TopicCandidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Source" (
    "id" TEXT NOT NULL,
    "episodeId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "publisher" TEXT,
    "kind" "SourceKind" NOT NULL,
    "tier" INTEGER NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "accessedAt" TIMESTAMP(3) NOT NULL,
    "contentHash" TEXT NOT NULL,
    "snapshotPath" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Source_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Excerpt" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "locator" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Excerpt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScriptVersion" (
    "id" TEXT NOT NULL,
    "episodeId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "author" "ScriptAuthor" NOT NULL,
    "body" JSONB NOT NULL,
    "wordCount" INTEGER NOT NULL,
    "estimatedSeconds" INTEGER NOT NULL,
    "status" "ScriptStatus" NOT NULL DEFAULT 'draft',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScriptVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Claim" (
    "id" TEXT NOT NULL,
    "scriptVersionId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "type" "ClaimType" NOT NULL,
    "requiredSources" INTEGER NOT NULL DEFAULT 1,
    "verdict" "ClaimVerdict" NOT NULL DEFAULT 'unverified',
    "verifierNote" TEXT,

    CONSTRAINT "Claim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimExcerpt" (
    "claimId" TEXT NOT NULL,
    "excerptId" TEXT NOT NULL,

    CONSTRAINT "ClaimExcerpt_pkey" PRIMARY KEY ("claimId","excerptId")
);

-- CreateTable
CREATE TABLE "Approval" (
    "id" TEXT NOT NULL,
    "episodeId" TEXT NOT NULL,
    "gate" "ApprovalGate" NOT NULL,
    "decision" "ApprovalDecision" NOT NULL,
    "notes" TEXT,
    "stageRunId" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Approval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StageRun" (
    "id" TEXT NOT NULL,
    "episodeId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "stageVersion" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "status" "StageRunStatus" NOT NULL,
    "attempt" INTEGER NOT NULL,
    "inputRef" TEXT,
    "outputRef" TEXT,
    "error" TEXT,
    "reusedFromId" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StageRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CostEntry" (
    "id" TEXT NOT NULL,
    "episodeId" TEXT NOT NULL,
    "stageRunId" TEXT,
    "provider" TEXT NOT NULL,
    "model" TEXT,
    "unit" TEXT NOT NULL,
    "quantity" DECIMAL(20,4) NOT NULL,
    "usd" DECIMAL(14,8) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CostEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BudgetHold" (
    "id" TEXT NOT NULL,
    "episodeId" TEXT NOT NULL,
    "stageRunId" TEXT,
    "usd" DECIMAL(14,8) NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "BudgetHold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" TEXT NOT NULL,
    "episodeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "provider" TEXT,
    "path" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "licence" TEXT,
    "attribution" TEXT,
    "sourceUrl" TEXT,
    "usd" DECIMAL(14,8) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Episode_slug_key" ON "Episode"("slug");

-- CreateIndex
CREATE INDEX "Episode_status_idx" ON "Episode"("status");

-- CreateIndex
CREATE INDEX "TopicCandidate_company_idx" ON "TopicCandidate"("company");

-- CreateIndex
CREATE INDEX "TopicCandidate_status_idx" ON "TopicCandidate"("status");

-- CreateIndex
CREATE INDEX "Source_episodeId_idx" ON "Source"("episodeId");

-- CreateIndex
CREATE INDEX "Excerpt_sourceId_idx" ON "Excerpt"("sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "ScriptVersion_episodeId_version_key" ON "ScriptVersion"("episodeId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Claim_scriptVersionId_key_key" ON "Claim"("scriptVersionId", "key");

-- CreateIndex
CREATE INDEX "Approval_episodeId_gate_idx" ON "Approval"("episodeId", "gate");

-- CreateIndex
CREATE INDEX "StageRun_idempotencyKey_status_idx" ON "StageRun"("idempotencyKey", "status");

-- CreateIndex
CREATE INDEX "StageRun_episodeId_createdAt_idx" ON "StageRun"("episodeId", "createdAt");

-- CreateIndex
CREATE INDEX "CostEntry_episodeId_idx" ON "CostEntry"("episodeId");

-- CreateIndex
CREATE INDEX "BudgetHold_episodeId_releasedAt_idx" ON "BudgetHold"("episodeId", "releasedAt");

-- CreateIndex
CREATE INDEX "Asset_episodeId_kind_idx" ON "Asset"("episodeId", "kind");

-- AddForeignKey
ALTER TABLE "TopicCandidate" ADD CONSTRAINT "TopicCandidate_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Source" ADD CONSTRAINT "Source_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Excerpt" ADD CONSTRAINT "Excerpt_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "Source"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScriptVersion" ADD CONSTRAINT "ScriptVersion_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_scriptVersionId_fkey" FOREIGN KEY ("scriptVersionId") REFERENCES "ScriptVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimExcerpt" ADD CONSTRAINT "ClaimExcerpt_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimExcerpt" ADD CONSTRAINT "ClaimExcerpt_excerptId_fkey" FOREIGN KEY ("excerptId") REFERENCES "Excerpt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_stageRunId_fkey" FOREIGN KEY ("stageRunId") REFERENCES "StageRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StageRun" ADD CONSTRAINT "StageRun_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StageRun" ADD CONSTRAINT "StageRun_reusedFromId_fkey" FOREIGN KEY ("reusedFromId") REFERENCES "StageRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CostEntry" ADD CONSTRAINT "CostEntry_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CostEntry" ADD CONSTRAINT "CostEntry_stageRunId_fkey" FOREIGN KEY ("stageRunId") REFERENCES "StageRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetHold" ADD CONSTRAINT "BudgetHold_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetHold" ADD CONSTRAINT "BudgetHold_stageRunId_fkey" FOREIGN KEY ("stageRunId") REFERENCES "StageRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Source tiers are 1 (filings, court records, official data, company statements),
-- 2 (established news, trade press) or 3 (everything else). Prisma can't express CHECK
-- constraints, so it lives here.
ALTER TABLE "Source" ADD CONSTRAINT "Source_tier_check" CHECK ("tier" BETWEEN 1 AND 3);
