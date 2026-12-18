import { stageFromStatus } from '@tbbe/core';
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
