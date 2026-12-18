import { randomUUID } from "node:crypto";
import {
  approvals,
  asc,
  costEntries,
  desc,
  episodes,
  eq,
  sql,
  stageRuns,
  type Approval,
  type CostEntry,
  type Database,
  type Episode,
  type StageRun,
  type StageRunStatus,
} from "@tbbe/db";
import { getPipeline } from "./pipelines";

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "episode"
  );
}

export interface CreateEpisodeInput {
  workingTitle: string;
  pipeline?: string;
  slug?: string;
  company?: string | null;
  costCapUsd?: number;
  targetMinutes?: number;
}

export async function createEpisode(db: Database, input: CreateEpisodeInput): Promise<Episode> {
  const pipeline = input.pipeline ?? "documentary";
  getPipeline(pipeline);
  const [episode] = await db
    .insert(episodes)
    .values({
      slug: input.slug ?? `${slugify(input.workingTitle)}-${randomUUID().slice(0, 6)}`,
      workingTitle: input.workingTitle,
      company: input.company ?? null,
      pipeline,
      ...(input.costCapUsd !== undefined ? { costCapUsd: input.costCapUsd } : {}),
      ...(input.targetMinutes !== undefined ? { targetMinutes: input.targetMinutes } : {}),
    })
    .returning();
  return episode!;
}

export interface EpisodeSummary extends Episode {
  spentUsd: number;
}

export async function listEpisodeSummaries(db: Database, limit = 100): Promise<EpisodeSummary[]> {
  const spend = db
    .select({
      episodeId: costEntries.episodeId,
      spent: sql<string>`sum(${costEntries.usd})`.as("spent"),
    })
    .from(costEntries)
    .groupBy(costEntries.episodeId)
    .as("spend");
  const rows = await db
    .select({ episode: episodes, spent: spend.spent })
    .from(episodes)
    .leftJoin(spend, eq(spend.episodeId, episodes.id))
    .orderBy(desc(episodes.createdAt))
    .limit(limit);
  return rows.map((r) => ({ ...r.episode, spentUsd: Number(r.spent ?? 0) }));
}

export type TimelineStatus = StageRunStatus | "not_started" | "waiting";

export interface TimelineEntry {
  stage: string;
  status: TimelineStatus;
  attempt: number;
  run: StageRun | null;
}

export interface EpisodeDetail {
  episode: Episode;
  spentUsd: number;
  runs: StageRun[];
  costs: CostEntry[];
  approvals: Approval[];
  timeline: TimelineEntry[];
}

/** Latest run per pipeline stage, in pipeline order. */
export function buildTimeline(episode: Episode, runs: StageRun[]): TimelineEntry[] {
  let pipeline: readonly string[] = [];
  try {
    pipeline = getPipeline(episode.pipeline);
  } catch {
    pipeline = [...new Set(runs.map((r) => r.stage))];
  }
  return pipeline.map((stage) => {
    const latest = runs.filter((r) => r.stage === stage).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    const waiting = episode.currentStage === stage && episode.status.startsWith("awaiting_");
    return {
      stage,
      status: waiting ? "waiting" : (latest?.status ?? "not_started"),
      attempt: latest?.attempt ?? 0,
      run: latest ?? null,
    };
  });
}

export async function getEpisodeDetail(db: Database, episodeId: string): Promise<EpisodeDetail | null> {
  const [episode] = await db.select().from(episodes).where(eq(episodes.id, episodeId));
  if (!episode) return null;
  const [runs, costs, approvalRows] = await Promise.all([
    db.select().from(stageRuns).where(eq(stageRuns.episodeId, episodeId)).orderBy(asc(stageRuns.createdAt)),
    db.select().from(costEntries).where(eq(costEntries.episodeId, episodeId)).orderBy(asc(costEntries.createdAt)),
    db.select().from(approvals).where(eq(approvals.episodeId, episodeId)).orderBy(asc(approvals.decidedAt)),
  ]);
  const spentUsd = costs.reduce((total, c) => total + c.usd, 0);
  return { episode, spentUsd, runs, costs, approvals: approvalRows, timeline: buildTimeline(episode, runs) };
}
