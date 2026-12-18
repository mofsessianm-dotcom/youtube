import { stageFromStatus, topicScoreOutputSchema } from '@tbbe/core';
import { Prisma, type StageRun } from '@tbbe/db';
import { services } from './server';

const ZERO = new Prisma.Decimal(0);

export interface EpisodeRow {
  id: string;
  slug: string;
  workingTitle: string;
  pipeline: string;
  status: string;
  currentStage: string | null;
  spentUsd: Prisma.Decimal;
  heldUsd: Prisma.Decimal;
  capUsd: Prisma.Decimal;
  createdAt: Date;
}

/** /episodes: every episode with status, current stage and spend against the cap. */
export async function listEpisodes(): Promise<EpisodeRow[]> {
  const { db } = services();
  const episodes = await db.episode.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
  const ids = episodes.map((e) => e.id);
  const [spent, held, latestRuns] = await Promise.all([
    db.costEntry.groupBy({
      by: ['episodeId'],
      where: { episodeId: { in: ids } },
      _sum: { usd: true },
    }),
    db.budgetHold.groupBy({
      by: ['episodeId'],
      where: { episodeId: { in: ids }, releasedAt: null },
      _sum: { usd: true },
    }),
    db.stageRun.findMany({
      where: { episodeId: { in: ids } },
      orderBy: { createdAt: 'desc' },
      distinct: ['episodeId'],
      select: { episodeId: true, stage: true },
    }),
  ]);
  const spentBy = new Map(spent.map((s) => [s.episodeId, s._sum.usd ?? ZERO]));
  const heldBy = new Map(held.map((h) => [h.episodeId, h._sum.usd ?? ZERO]));
  const latestBy = new Map(latestRuns.map((r) => [r.episodeId, r.stage]));
  return episodes.map((e) => ({
    id: e.id,
    slug: e.slug,
    workingTitle: e.workingTitle,
    pipeline: e.pipeline,
    status: e.status,
    currentStage: stageFromStatus(e.status) ?? latestBy.get(e.id) ?? null,
    spentUsd: spentBy.get(e.id) ?? ZERO,
    heldUsd: heldBy.get(e.id) ?? ZERO,
    capUsd: e.costCapUsd,
    createdAt: e.createdAt,
  }));
}

export type TimelineState =
  | 'pending'
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'reused'
  | 'failed'
  | 'paused_budget'
  | 'awaiting_approval'
  | 'canceled';

export interface TimelineEntry {
  stage: string;
  state: TimelineState;
  isGate: boolean;
  paid: boolean;
  implemented: boolean;
  milestone: number;
  executions: number;
  reuses: number;
}

/** /episodes/[id]: the stage timeline, every run with its attempts and errors, and the cost ledger. */
export async function getEpisodeDetail(id: string) {
  const { db, registry } = services();
  const episode = await db.episode.findUnique({ where: { id } });
  if (!episode) return null;
  const [runs, costEntries, approvals, spent, held] = await Promise.all([
    db.stageRun.findMany({ where: { episodeId: id }, orderBy: { createdAt: 'asc' } }),
    db.costEntry.findMany({ where: { episodeId: id }, orderBy: { createdAt: 'asc' } }),
    db.approval.findMany({ where: { episodeId: id }, orderBy: { decidedAt: 'asc' } }),
    db.costEntry.aggregate({ where: { episodeId: id }, _sum: { usd: true } }),
    db.budgetHold.aggregate({ where: { episodeId: id, releasedAt: null }, _sum: { usd: true } }),
  ]);

  const stages = registry.pipelineNames().includes(episode.pipeline)
    ? registry.pipeline(episode.pipeline).stages
    : [];
  const timeline: TimelineEntry[] = stages.map((stage) => {
    const def = registry.get(stage);
    const mine = runs.filter((r) => r.stage === stage);
    const latest = mine.at(-1);
    return {
      stage,
      state: latest ? runState(latest) : 'pending',
      isGate: def.isGate,
      paid: def.paid,
      implemented: def.implemented,
      milestone: def.milestone,
      executions: mine.filter((r) => r.reusedFromId === null && r.status !== 'awaiting_approval')
        .length,
      reuses: mine.filter((r) => r.reusedFromId !== null).length,
    };
  });
  const stageByRun = new Map(runs.map((r) => [r.id, r.stage]));
  const pausedRun = [...runs].reverse().find((r) => r.status === 'paused_budget');

  return {
    episode,
    timeline,
    runs,
    costEntries: costEntries.map((c) => ({
      ...c,
      stage: c.stageRunId ? stageByRun.get(c.stageRunId) : null,
    })),
    approvals,
    spentUsd: spent._sum.usd ?? ZERO,
    heldUsd: held._sum.usd ?? ZERO,
    pausedReason: episode.status === 'paused_budget' ? (pausedRun?.error ?? null) : null,
  };
}

export function runState(run: StageRun): TimelineState {
  if (run.reusedFromId) return 'reused';
  return run.status;
}

export interface ShortlistVideo {
  videoId: string;
  title: string;
  channelTitle: string;
  url: string;
  views: number;
  outlierRatio: number | null;
  publishedAt: string;
  relevant: boolean;
  counted: boolean;
}

export interface ShortlistEntry {
  id: string;
  rank: number;
  company: string;
  angle: string;
  decisiveMoment: string;
  logline: string;
  ticker: string | null;
  scores: { demand: number; gap: number; sourceability: number; story: number; evergreen: number };
  total: number;
  videos: ShortlistVideo[];
  medianOutlierRatio: number | null;
  sourceability: Record<string, unknown>;
  storyNotes: Record<string, string> | null;
}

/** /topics: searches still running, and shortlists waiting for your pick. */
export async function getTopicsPage() {
  const { db, storage } = services();
  const searching = await db.episode.findMany({
    where: {
      pipeline: 'main',
      status: {
        in: [
          'created',
          'topic_discover_running',
          'topic_score_running',
          'topic_discover_failed',
          'topic_score_failed',
          'paused_budget',
        ],
      },
      company: null,
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  const awaiting = await db.episode.findMany({
    where: { status: 'awaiting_topic_approval' },
    orderBy: { createdAt: 'desc' },
  });
  const shortlists = [];
  for (const episode of awaiting) {
    const gateRun = await db.stageRun.findFirst({
      where: { episodeId: episode.id, stage: 'gate.topic', status: 'awaiting_approval' },
      orderBy: { createdAt: 'desc' },
    });
    if (!gateRun?.inputRef) continue;
    const input = topicScoreOutputSchema.parse(
      JSON.parse((await storage.get(gateRun.inputRef)).toString()),
    );
    const rows = await db.topicCandidate.findMany({
      where: { id: { in: input.shortlist.map((s) => s.id) } },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const entries: ShortlistEntry[] = input.shortlist.map((s, i) => {
      const evidence = (byId.get(s.id)?.evidence ?? {}) as {
        demand?: { videos?: ShortlistVideo[]; medianOutlierRatio?: number | null };
        sourceability?: Record<string, unknown>;
        story?: Record<string, string>;
      };
      return {
        id: s.id,
        rank: i + 1,
        company: s.company,
        angle: s.angle,
        decisiveMoment: s.decisiveMoment,
        logline: s.logline,
        ticker: s.ticker,
        scores: s.scores,
        total: s.total,
        videos: evidence.demand?.videos ?? [],
        medianOutlierRatio: evidence.demand?.medianOutlierRatio ?? null,
        sourceability: evidence.sourceability ?? {},
        storyNotes: evidence.story ?? null,
      };
    });
    const rejected = await db.topicCandidate.count({
      where: { episodeId: episode.id, status: 'rejected' },
    });
    const total = await db.topicCandidate.count({ where: { episodeId: episode.id } });
    shortlists.push({ episode, entries, rejected, total });
  }
  return { searching, shortlists };
}
