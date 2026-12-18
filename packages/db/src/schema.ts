import {
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const money = (name: string) => numeric(name, { precision: 12, scale: 6, mode: "number" });

// ---------------------------------------------------------------- enums

export const episodeStatus = pgEnum("episode_status", [
  "draft",
  "running",
  "awaiting_topic_approval",
  "awaiting_script_approval",
  "awaiting_final_approval",
  "paused_budget",
  "failed",
  "completed",
  "canceled",
]);

export const stageRunStatus = pgEnum("stage_run_status", [
  "queued",
  "running",
  "succeeded",
  "failed",
  "paused_budget",
  "canceled",
]);

export const topicStatus = pgEnum("topic_status", ["candidate", "shortlisted", "picked", "rejected"]);

export const sourceKind = pgEnum("source_kind", [
  "sec_filing",
  "court_record",
  "company_statement",
  "official_data",
  "trade_press",
  "news",
  "other",
]);

export const scriptAuthor = pgEnum("script_author", ["ai", "human"]);

export const scriptStatus = pgEnum("script_status", ["draft", "checking", "ready", "approved", "superseded"]);

export const claimType = pgEnum("claim_type", ["number", "date", "name", "allegation", "quote", "general"]);

export const claimVerdict = pgEnum("claim_verdict", [
  "unverified",
  "supported",
  "partial",
  "contradicted",
  "insufficient",
]);

export const approvalGate = pgEnum("approval_gate", ["topic", "script", "final"]);

export const approvalDecision = pgEnum("approval_decision", ["approved", "changes_requested", "rejected"]);

// ---------------------------------------------------------------- tables

export const episodes = pgTable("episodes", {
  id: id(),
  slug: text("slug").notNull().unique(),
  workingTitle: text("working_title").notNull(),
  company: text("company"),
  pipeline: text("pipeline").notNull().default("documentary"),
  status: episodeStatus("status").notNull().default("draft"),
  currentStage: text("current_stage"),
  /** Bumped on every resume or re-run so queue job ids stay unique per run. */
  runToken: integer("run_token").notNull().default(0),
  targetMinutes: integer("target_minutes").notNull().default(11),
  costCapUsd: money("cost_cap_usd").notNull().default(10),
  lastError: text("last_error"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const topicCandidates = pgTable(
  "topic_candidates",
  {
    id: id(),
    episodeId: text("episode_id").references(() => episodes.id, { onDelete: "set null" }),
    company: text("company").notNull(),
    angle: text("angle").notNull(),
    decisiveMoment: text("decisive_moment").notNull(),
    logline: text("logline").notNull(),
    demandScore: doublePrecision("demand_score"),
    gapScore: doublePrecision("gap_score"),
    sourceabilityScore: doublePrecision("sourceability_score"),
    storyScore: doublePrecision("story_score"),
    evergreenScore: doublePrecision("evergreen_score"),
    totalScore: doublePrecision("total_score"),
    evidence: jsonb("evidence").$type<Record<string, unknown>>(),
    status: topicStatus("status").notNull().default("candidate"),
    createdAt: createdAt(),
  },
  (t) => [index("topic_candidates_status_idx").on(t.status)],
);

export const sources = pgTable(
  "sources",
  {
    id: id(),
    episodeId: text("episode_id")
      .notNull()
      .references(() => episodes.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    title: text("title"),
    publisher: text("publisher"),
    kind: sourceKind("kind").notNull(),
    tier: integer("tier").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    accessedAt: timestamp("accessed_at", { withTimezone: true }).notNull().defaultNow(),
    contentHash: text("content_hash"),
    snapshotPath: text("snapshot_path"),
  },
  (t) => [index("sources_episode_idx").on(t.episodeId)],
);

export const excerpts = pgTable(
  "excerpts",
  {
    id: id(),
    sourceId: text("source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    locator: text("locator"),
  },
  (t) => [index("excerpts_source_idx").on(t.sourceId)],
);

export const scriptVersions = pgTable(
  "script_versions",
  {
    id: id(),
    episodeId: text("episode_id")
      .notNull()
      .references(() => episodes.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    author: scriptAuthor("author").notNull(),
    body: jsonb("body").$type<Record<string, unknown>>().notNull(),
    wordCount: integer("word_count").notNull(),
    estimatedSeconds: integer("estimated_seconds").notNull(),
    status: scriptStatus("status").notNull().default("draft"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("script_versions_episode_version_idx").on(t.episodeId, t.version)],
);

export const claims = pgTable(
  "claims",
  {
    id: id(),
    scriptVersionId: text("script_version_id")
      .notNull()
      .references(() => scriptVersions.id, { onDelete: "cascade" }),
    /** The marker id used inside the script body, e.g. "c3". */
    key: text("key").notNull(),
    text: text("text").notNull(),
    type: claimType("type").notNull(),
    requiredSources: integer("required_sources").notNull().default(1),
    verdict: claimVerdict("verdict").notNull().default("unverified"),
    verifierNote: text("verifier_note"),
  },
  (t) => [uniqueIndex("claims_script_key_idx").on(t.scriptVersionId, t.key)],
);

export const claimExcerpts = pgTable(
  "claim_excerpts",
  {
    claimId: text("claim_id")
      .notNull()
      .references(() => claims.id, { onDelete: "cascade" }),
    excerptId: text("excerpt_id")
      .notNull()
      .references(() => excerpts.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.claimId, t.excerptId] })],
);

export const approvals = pgTable(
  "approvals",
  {
    id: id(),
    episodeId: text("episode_id")
      .notNull()
      .references(() => episodes.id, { onDelete: "cascade" }),
    gate: approvalGate("gate").notNull(),
    decision: approvalDecision("decision").notNull(),
    notes: text("notes"),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("approvals_episode_idx").on(t.episodeId)],
);

export const stageRuns = pgTable(
  "stage_runs",
  {
    id: id(),
    episodeId: text("episode_id")
      .notNull()
      .references(() => episodes.id, { onDelete: "cascade" }),
    stage: text("stage").notNull(),
    stageVersion: integer("stage_version").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    inputHash: text("input_hash").notNull(),
    status: stageRunStatus("status").notNull().default("queued"),
    /** Number of times the stage has actually executed for this key. Reused runs do not increment it. */
    attempt: integer("attempt").notNull().default(0),
    inputRef: text("input_ref"),
    outputRef: text("output_ref"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("stage_runs_episode_idx").on(t.episodeId, t.createdAt)],
);

export const costEntries = pgTable(
  "cost_entries",
  {
    id: id(),
    episodeId: text("episode_id")
      .notNull()
      .references(() => episodes.id, { onDelete: "cascade" }),
    stageRunId: text("stage_run_id").references(() => stageRuns.id, { onDelete: "set null" }),
    provider: text("provider").notNull(),
    model: text("model"),
    unit: text("unit").notNull(),
    quantity: doublePrecision("quantity").notNull(),
    usd: money("usd").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("cost_entries_episode_idx").on(t.episodeId)],
);

/** Media and other files produced in later milestones (narration, images, renders). */
export const assets = pgTable(
  "assets",
  {
    id: id(),
    episodeId: text("episode_id")
      .notNull()
      .references(() => episodes.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    provider: text("provider"),
    path: text("path").notNull(),
    contentHash: text("content_hash"),
    licence: text("licence"),
    attribution: text("attribution"),
    sourceUrl: text("source_url"),
    usd: money("usd").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("assets_episode_idx").on(t.episodeId)],
);

export type Episode = typeof episodes.$inferSelect;
export type NewEpisode = typeof episodes.$inferInsert;
export type StageRun = typeof stageRuns.$inferSelect;
export type CostEntry = typeof costEntries.$inferSelect;
export type Approval = typeof approvals.$inferSelect;
export type EpisodeStatus = (typeof episodeStatus.enumValues)[number];
export type StageRunStatus = (typeof stageRunStatus.enumValues)[number];
export type ApprovalGate = (typeof approvalGate.enumValues)[number];
export type ApprovalDecision = (typeof approvalDecision.enumValues)[number];
