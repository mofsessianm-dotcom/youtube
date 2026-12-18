import {
  lintScript,
  loadScript,
  researchCollectOutputSchema,
  researchPlanOutputSchema,
  scriptLintOutputSchema,
  stageFromStatus,
  topicScoreOutputSchema,
  type ScriptLintOutput,
} from '@tbbe/core';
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
    costs: costByStage(
      costEntries.map((c) => ({
        stage: c.stageRunId ? stageByRun.get(c.stageRunId) : null,
        model: c.model,
        usd: c.usd,
      })),
    ),
    hasResearch: runs.some((r) => r.stage === 'research.collect' && r.status === 'succeeded'),
    hasScript: runs.some((r) => r.stage === 'script.draft' && r.status === 'succeeded'),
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

// ---------- script page ----------

export interface ScriptClaimView {
  key: string;
  text: string;
  type: string;
  verdict: string;
  verifierNote: string | null;
  suggestedCorrection: string | null;
  requiredSources: number;
  excerpts: {
    id: string;
    text: string;
    locator: string;
    source: {
      url: string;
      title: string;
      publisher: string | null;
      kind: string;
      tier: number;
      publishedAt: string | null;
      snapshotUrl: string;
    };
  }[];
}

/** A lint report as the page shows it (the gate's stored report, or one computed here). */
export type LintView = Omit<ScriptLintOutput, 'scriptVersionId'>;

export interface ScriptVersionView {
  id: string;
  version: number;
  author: string;
  status: string;
  wordCount: number;
  estimatedSeconds: number;
  createdAt: Date;
}

/** /episodes/[id]/script: a version (latest by default) with claims, evidence and lint. */
export async function getScriptPage(id: string, requestedVersion?: number) {
  const { db, storage, config } = services();
  const episode = await db.episode.findUnique({ where: { id } });
  if (!episode) return null;
  const versions: ScriptVersionView[] = await db.scriptVersion.findMany({
    where: { episodeId: id },
    orderBy: { version: 'desc' },
    select: {
      id: true,
      version: true,
      author: true,
      status: true,
      wordCount: true,
      estimatedSeconds: true,
      createdAt: true,
    },
  });
  const approvals = await db.approval.findMany({
    where: { episodeId: id, gate: 'script' },
    orderBy: { decidedAt: 'asc' },
  });
  const latest = versions[0];
  if (!latest) return { episode, versions, approvals, script: null };
  const chosen = versions.find((v) => v.version === requestedVersion) ?? latest;
  const script = await loadScript(db, chosen.id);

  // The gate decides on its stored lint report; other versions are linted here (it's cheap).
  const gateRun = await db.stageRun.findFirst({
    where: { episodeId: id, stage: 'gate.script', status: 'awaiting_approval' },
    orderBy: { createdAt: 'desc' },
  });
  const gateLint = gateRun?.inputRef
    ? scriptLintOutputSchema.parse(JSON.parse((await storage.get(gateRun.inputRef)).toString()))
    : null;
  const lint: LintView =
    gateLint?.scriptVersionId === chosen.id
      ? gateLint
      : lintScript(
          script.body,
          new Map(script.claims.map((c) => [c.key, c.verdict])),
          config.writing,
        );
  const awaiting =
    episode.status === 'awaiting_script_approval' && gateLint?.scriptVersionId === latest.id;

  const claims: ScriptClaimView[] = script.claims.map((c) => ({
    key: c.key,
    text: c.text,
    type: c.type,
    verdict: c.verdict,
    verifierNote: c.verifierNote,
    suggestedCorrection: c.suggestedCorrection,
    requiredSources: c.requiredSources,
    excerpts: c.excerpts.map((e) => ({
      id: e.id,
      text: e.text,
      locator: e.locator,
      source: {
        url: e.source.url,
        title: e.source.title,
        publisher: e.source.publisher,
        kind: e.source.kind,
        tier: e.source.tier,
        publishedAt: e.source.publishedAt?.toISOString().slice(0, 10) ?? null,
        snapshotUrl: `/api/storage/${e.source.snapshotPath}`,
      },
    })),
  }));

  return {
    episode,
    versions,
    approvals,
    script: {
      version: chosen,
      isLatest: chosen.id === latest.id,
      body: script.body,
      claims,
      lint,
      lintFromGate: gateLint?.scriptVersionId === chosen.id,
      awaiting,
      editable: awaiting && chosen.id === latest.id,
    },
  };
}

// ---------- research page ----------

async function latestOutput<T>(
  episodeId: string,
  stage: string,
  schema: { parse: (v: unknown) => T },
): Promise<T | null> {
  const { db, storage } = services();
  const run = await db.stageRun.findFirst({
    where: { episodeId, stage, status: 'succeeded', outputRef: { not: null } },
    orderBy: { createdAt: 'desc' },
  });
  if (!run?.outputRef) return null;
  return schema.parse(JSON.parse((await storage.get(run.outputRef)).toString()));
}

/** /episodes/[id]/research: the research plan, and the sources in use grouped by tier. */
export async function getResearchPage(id: string) {
  const { db } = services();
  const episode = await db.episode.findUnique({ where: { id } });
  if (!episode) return null;
  const [plan, collect] = await Promise.all([
    latestOutput(id, 'research.plan', researchPlanOutputSchema),
    latestOutput(id, 'research.collect', researchCollectOutputSchema),
  ]);
  const sources = collect
    ? await db.source.findMany({
        where: { id: { in: collect.sourceIds } },
        include: { excerpts: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
        orderBy: [{ tier: 'asc' }, { createdAt: 'asc' }],
      })
    : [];
  // Which claims of the latest script cite each excerpt.
  const latest = await db.scriptVersion.findFirst({
    where: { episodeId: id },
    orderBy: { version: 'desc' },
    select: { id: true, version: true },
  });
  const links = latest
    ? await db.claimExcerpt.findMany({
        where: { claim: { scriptVersionId: latest.id } },
        select: { excerptId: true, claim: { select: { key: true } } },
      })
    : [];
  const citedBy = new Map<string, string[]>();
  for (const l of links)
    citedBy.set(l.excerptId, [...(citedBy.get(l.excerptId) ?? []), l.claim.key]);
  const tiers = [1, 2, 3].map((tier) => ({
    tier,
    sources: sources
      .filter((s) => s.tier === tier)
      .map((s) => ({
        ...s,
        snapshotUrl: `/api/storage/${s.snapshotPath}`,
        excerpts: s.excerpts.map((e) => ({ ...e, citedBy: citedBy.get(e.id) ?? [] })),
      })),
  }));
  return { episode, plan, collect, tiers, scriptVersion: latest?.version ?? null };
}

// ---------- cost breakdown ----------

export interface StageCost {
  stage: string;
  usd: number;
  claudeUsd: number;
  entries: number;
}

/** Spend per stage, and what part of it was Claude (models named claude-*). */
export function costByStage(
  entries: { stage: string | null | undefined; model: string | null; usd: Prisma.Decimal }[],
): { stages: StageCost[]; claudeUsd: number } {
  const byStage = new Map<string, StageCost>();
  let claudeUsd = 0;
  for (const e of entries) {
    const stage = e.stage ?? '(no stage)';
    const row = byStage.get(stage) ?? { stage, usd: 0, claudeUsd: 0, entries: 0 };
    const usd = e.usd.toNumber();
    row.usd += usd;
    row.entries += 1;
    if (e.model?.startsWith('claude')) {
      row.claudeUsd += usd;
      claudeUsd += usd;
    }
    byStage.set(stage, row);
  }
  return { stages: [...byStage.values()], claudeUsd };
}
