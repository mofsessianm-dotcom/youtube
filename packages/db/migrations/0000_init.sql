CREATE TYPE "public"."approval_decision" AS ENUM('approved', 'changes_requested', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."approval_gate" AS ENUM('topic', 'script', 'final');--> statement-breakpoint
CREATE TYPE "public"."claim_type" AS ENUM('number', 'date', 'name', 'allegation', 'quote', 'general');--> statement-breakpoint
CREATE TYPE "public"."claim_verdict" AS ENUM('unverified', 'supported', 'partial', 'contradicted', 'insufficient');--> statement-breakpoint
CREATE TYPE "public"."episode_status" AS ENUM('draft', 'running', 'awaiting_topic_approval', 'awaiting_script_approval', 'awaiting_final_approval', 'paused_budget', 'failed', 'completed', 'canceled');--> statement-breakpoint
CREATE TYPE "public"."script_author" AS ENUM('ai', 'human');--> statement-breakpoint
CREATE TYPE "public"."script_status" AS ENUM('draft', 'checking', 'ready', 'approved', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."source_kind" AS ENUM('sec_filing', 'court_record', 'company_statement', 'official_data', 'trade_press', 'news', 'other');--> statement-breakpoint
CREATE TYPE "public"."stage_run_status" AS ENUM('queued', 'running', 'succeeded', 'failed', 'paused_budget', 'canceled');--> statement-breakpoint
CREATE TYPE "public"."topic_status" AS ENUM('candidate', 'shortlisted', 'picked', 'rejected');--> statement-breakpoint
CREATE TABLE "approvals" (
	"id" text PRIMARY KEY NOT NULL,
	"episode_id" text NOT NULL,
	"gate" "approval_gate" NOT NULL,
	"decision" "approval_decision" NOT NULL,
	"notes" text,
	"payload" jsonb,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" text PRIMARY KEY NOT NULL,
	"episode_id" text NOT NULL,
	"kind" text NOT NULL,
	"provider" text,
	"path" text NOT NULL,
	"content_hash" text,
	"licence" text,
	"attribution" text,
	"source_url" text,
	"usd" numeric(12, 6) DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "claim_excerpts" (
	"claim_id" text NOT NULL,
	"excerpt_id" text NOT NULL,
	CONSTRAINT "claim_excerpts_claim_id_excerpt_id_pk" PRIMARY KEY("claim_id","excerpt_id")
);
--> statement-breakpoint
CREATE TABLE "claims" (
	"id" text PRIMARY KEY NOT NULL,
	"script_version_id" text NOT NULL,
	"key" text NOT NULL,
	"text" text NOT NULL,
	"type" "claim_type" NOT NULL,
	"required_sources" integer DEFAULT 1 NOT NULL,
	"verdict" "claim_verdict" DEFAULT 'unverified' NOT NULL,
	"verifier_note" text
);
--> statement-breakpoint
CREATE TABLE "cost_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"episode_id" text NOT NULL,
	"stage_run_id" text,
	"provider" text NOT NULL,
	"model" text,
	"unit" text NOT NULL,
	"quantity" double precision NOT NULL,
	"usd" numeric(12, 6) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "episodes" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"working_title" text NOT NULL,
	"company" text,
	"pipeline" text DEFAULT 'documentary' NOT NULL,
	"status" "episode_status" DEFAULT 'draft' NOT NULL,
	"current_stage" text,
	"run_token" integer DEFAULT 0 NOT NULL,
	"target_minutes" integer DEFAULT 11 NOT NULL,
	"cost_cap_usd" numeric(12, 6) DEFAULT 10 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "episodes_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "excerpts" (
	"id" text PRIMARY KEY NOT NULL,
	"source_id" text NOT NULL,
	"text" text NOT NULL,
	"locator" text
);
--> statement-breakpoint
CREATE TABLE "script_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"episode_id" text NOT NULL,
	"version" integer NOT NULL,
	"author" "script_author" NOT NULL,
	"body" jsonb NOT NULL,
	"word_count" integer NOT NULL,
	"estimated_seconds" integer NOT NULL,
	"status" "script_status" DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"id" text PRIMARY KEY NOT NULL,
	"episode_id" text NOT NULL,
	"url" text NOT NULL,
	"title" text,
	"publisher" text,
	"kind" "source_kind" NOT NULL,
	"tier" integer NOT NULL,
	"published_at" timestamp with time zone,
	"accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"content_hash" text,
	"snapshot_path" text
);
--> statement-breakpoint
CREATE TABLE "stage_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"episode_id" text NOT NULL,
	"stage" text NOT NULL,
	"stage_version" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"input_hash" text NOT NULL,
	"status" "stage_run_status" DEFAULT 'queued' NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"input_ref" text,
	"output_ref" text,
	"error" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stage_runs_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "topic_candidates" (
	"id" text PRIMARY KEY NOT NULL,
	"episode_id" text,
	"company" text NOT NULL,
	"angle" text NOT NULL,
	"decisive_moment" text NOT NULL,
	"logline" text NOT NULL,
	"demand_score" double precision,
	"gap_score" double precision,
	"sourceability_score" double precision,
	"story_score" double precision,
	"evergreen_score" double precision,
	"total_score" double precision,
	"evidence" jsonb,
	"status" "topic_status" DEFAULT 'candidate' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_excerpts" ADD CONSTRAINT "claim_excerpts_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_excerpts" ADD CONSTRAINT "claim_excerpts_excerpt_id_excerpts_id_fk" FOREIGN KEY ("excerpt_id") REFERENCES "public"."excerpts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_script_version_id_script_versions_id_fk" FOREIGN KEY ("script_version_id") REFERENCES "public"."script_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_entries" ADD CONSTRAINT "cost_entries_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_entries" ADD CONSTRAINT "cost_entries_stage_run_id_stage_runs_id_fk" FOREIGN KEY ("stage_run_id") REFERENCES "public"."stage_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "excerpts" ADD CONSTRAINT "excerpts_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "script_versions" ADD CONSTRAINT "script_versions_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stage_runs" ADD CONSTRAINT "stage_runs_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_candidates" ADD CONSTRAINT "topic_candidates_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approvals_episode_idx" ON "approvals" USING btree ("episode_id");--> statement-breakpoint
CREATE INDEX "assets_episode_idx" ON "assets" USING btree ("episode_id");--> statement-breakpoint
CREATE UNIQUE INDEX "claims_script_key_idx" ON "claims" USING btree ("script_version_id","key");--> statement-breakpoint
CREATE INDEX "cost_entries_episode_idx" ON "cost_entries" USING btree ("episode_id");--> statement-breakpoint
CREATE INDEX "excerpts_source_idx" ON "excerpts" USING btree ("source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "script_versions_episode_version_idx" ON "script_versions" USING btree ("episode_id","version");--> statement-breakpoint
CREATE INDEX "sources_episode_idx" ON "sources" USING btree ("episode_id");--> statement-breakpoint
CREATE INDEX "stage_runs_episode_idx" ON "stage_runs" USING btree ("episode_id","created_at");--> statement-breakpoint
CREATE INDEX "topic_candidates_status_idx" ON "topic_candidates" USING btree ("status");