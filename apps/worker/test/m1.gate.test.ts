import { writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  createLogger,
  loadScript,
  normaliseForMatch,
  parseEnv,
  researchCollectOutputSchema,
  resolveFromRoot,
  scriptLintOutputSchema,
  startTopicSearch,
  topicScoreOutputSchema,
} from '@tbbe/core';
import type { Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrchestrator, type Orchestrator } from '../src/orchestrator';
import { startWorker } from '../src/worker';
import { executions, waitForStatus } from './helpers';

/**
 * Milestone 1 gate, point 1 (BUILD_BRIEF.md): in mock mode, an end-to-end run from seed themes
 * to `awaiting_script_approval` that passes lint. Points 2 and 3 (a live episode, approved in
 * the dashboard, with its Claude spend in the ledger) are the run Taro does with real keys.
 * The dashboard gate (apps/web/test/m1.gate.test.ts) then reads, and approves, the episodes
 * recorded in m1-gate-episodes.json.
 */

const env = parseEnv({ ...process.env, RETRY_BASE_DELAY_MS: '50' });
const PAID_STAGES = [
  'topic.discover',
  'topic.score',
  'research.plan',
  'research.collect',
  'script.draft',
  'script.factcheck',
  'script.revise',
];

describe('Milestone 1 gate (mock end-to-end)', () => {
  let orchestrator: Orchestrator;
  let worker: Worker;
  let episodeId: string;

  async function gateInput(stage: 'gate.topic' | 'gate.script') {
    const run = await orchestrator.db.stageRun.findFirstOrThrow({
      where: { episodeId, stage, status: 'awaiting_approval' },
      orderBy: { createdAt: 'desc' },
    });
    return JSON.parse((await orchestrator.storage.get(run.inputRef!)).toString()) as unknown;
  }

  beforeAll(async () => {
    orchestrator = createOrchestrator(env, { logger: createLogger({ level: 'silent' }) });
    worker = startWorker(orchestrator);
    await worker.waitUntilReady();
    // An episode the channel already made (fictional): discovery must not propose it again.
    const past = await orchestrator.db.episode.create({
      data: {
        slug: 'gate-past-episode',
        workingTitle: 'Past episode',
        company: 'Blue Lagoon Ferries',
      },
    });
    await orchestrator.db.topicCandidate.create({
      data: {
        company: 'Blue Lagoon Ferries',
        angle: 'the ferry route it abandoned',
        decisiveMoment: 'x',
        logline: 'x',
        status: 'picked',
        episodeId: past.id,
      },
    });
  });

  afterAll(async () => {
    await worker?.close();
    await orchestrator?.close();
  });

  it('1. seed themes: 25 candidates, the repeat of a past episode rejected, the top 5 shortlisted with evidence', async () => {
    const { engine, db } = orchestrator;
    const episode = await startTopicSearch(engine, db, {
      mode: 'themes',
      themes: ['companies that collapsed after one decision'],
    });
    episodeId = episode.id;
    await waitForStatus(db, episodeId, 'awaiting_topic_approval', 60_000);

    const candidates = await db.topicCandidate.findMany({ where: { episodeId } });
    expect(candidates).toHaveLength(25);
    const rejected = candidates.filter((c) => c.status === 'rejected');
    expect(rejected.map((c) => c.company)).toEqual(['Blue Lagoon Ferries']);
    expect(rejected[0]!.rejectReason).toMatch(/^Duplicates a past episode/);

    const { shortlist } = topicScoreOutputSchema.parse(await gateInput('gate.topic'));
    expect(shortlist).toHaveLength(5);
    for (const entry of shortlist) {
      const row = candidates.find((c) => c.id === entry.id)!;
      expect(row.status).toBe('shortlisted');
      expect(row.evidence).toMatchObject({
        demand: { videos: expect.any(Array) as unknown },
        sourceability: { method: expect.any(String) as unknown },
      });
    }
  });

  it('2. picking a topic records the approval and turns the search into that episode', async () => {
    const { engine, db } = orchestrator;
    const { shortlist } = topicScoreOutputSchema.parse(await gateInput('gate.topic'));
    const pick = shortlist.find((s) => s.company === 'Acme Widgets');
    expect(pick, 'the public mock company should make the shortlist').toBeDefined();
    await engine.decideGate({
      episodeId,
      gate: 'gate.topic',
      decision: 'approved',
      payload: { candidateId: pick!.id },
    });
    const episode = await db.episode.findUniqueOrThrow({ where: { id: episodeId } });
    expect(episode.company).toBe('Acme Widgets');
    expect(episode.workingTitle).toBe(`Acme Widgets: ${pick!.angle}`);
    expect(await db.approval.count({ where: { episodeId, gate: 'topic' } })).toBe(1);
  });

  it('3. the episode runs research and scripting, and stops at gate.script', async () => {
    await waitForStatus(orchestrator.db, episodeId, 'awaiting_script_approval', 120_000);
  });

  it('4. research: at least 8 sources, 3 of them tier 1 (a public company), every excerpt verbatim', async () => {
    const { db, storage } = orchestrator;
    const [run] = await executions(db, episodeId, 'research.collect');
    const out = researchCollectOutputSchema.parse(
      JSON.parse((await storage.get(run!.outputRef!)).toString()),
    );
    expect(out.isPublic).toBe(true);
    expect(out.counts.sources).toBeGreaterThanOrEqual(8);
    expect(out.counts.tier1).toBeGreaterThanOrEqual(3);
    const sources = await db.source.findMany({
      where: { id: { in: out.sourceIds } },
      include: { excerpts: true },
    });
    expect(sources).toHaveLength(out.counts.sources);
    expect(sources.some((s) => s.url.includes('wikipedia.org'))).toBe(false);
    for (const source of sources) {
      const snapshot = normaliseForMatch((await storage.get(source.snapshotPath)).toString());
      for (const excerpt of source.excerpts) {
        expect(snapshot).toContain(normaliseForMatch(excerpt.text));
      }
    }
  });

  it('5. the draft cites excerpts; its planted unsupported claim is contradicted and revise cuts it', async () => {
    const { db } = orchestrator;
    const v1 = await db.scriptVersion.findFirstOrThrow({
      where: { episodeId, version: 1 },
      include: { claims: { include: { excerpts: true } } },
    });
    expect(v1.claims.every((c) => c.excerpts.length > 0)).toBe(true);
    expect(v1.claims.find((c) => c.key === 'c99')?.verdict).toBe('contradicted');
    const v2 = await db.scriptVersion.findFirstOrThrow({
      where: { episodeId, version: 2 },
      include: { claims: true },
    });
    expect(v2.author).toBe('ai');
    expect(v2.parentVersionId).toBe(v1.id);
    expect(v2.claims.some((c) => c.key === 'c99')).toBe(false);
  });

  it('6. the script waiting at the gate passes lint: 1,500 to 1,800 words, every claim supported', async () => {
    const lint = scriptLintOutputSchema.parse(await gateInput('gate.script'));
    expect(lint.failures).toEqual([]);
    expect(lint.passed).toBe(true);
    expect(lint.wordCount).toBeGreaterThanOrEqual(1500);
    expect(lint.wordCount).toBeLessThanOrEqual(1800);
    expect(lint.coldOpenSeconds).toBeLessThanOrEqual(30);
    const script = await loadScript(orchestrator.db, lint.scriptVersionId);
    expect(script.claims.length).toBeGreaterThan(0);
    expect(script.claims.every((c) => c.verdict === 'supported')).toBe(true);
  });

  it('7. every paid stage recorded its cost, and the Claude spend is under the $8 target', async () => {
    const { db } = orchestrator;
    const runs = await db.stageRun.findMany({
      where: { episodeId },
      select: { id: true, stage: true },
    });
    const stageOf = new Map(runs.map((r) => [r.id, r.stage]));
    const entries = await db.costEntry.findMany({ where: { episodeId } });
    const stagesWithCost = new Set(entries.map((e) => stageOf.get(e.stageRunId ?? '')));
    for (const stage of PAID_STAGES) expect(stagesWithCost, stage).toContain(stage);
    expect(entries.some((e) => e.unit === 'youtube_search_calls')).toBe(true);
    const claude = entries
      .filter((e) => e.model?.startsWith('claude-'))
      .reduce((sum, e) => sum + e.usd.toNumber(), 0);
    expect(claude).toBeGreaterThan(0);
    expect(claude).toBeLessThan(8);
  });

  it('8. leaves a second shortlist waiting and hands both episodes to the dashboard gate', async () => {
    const { engine, db } = orchestrator;
    const search = await startTopicSearch(engine, db, {
      mode: 'topic',
      topic: 'a pricing decision that backfired',
    });
    await waitForStatus(db, search.id, 'awaiting_topic_approval', 60_000);
    const script = await db.episode.findUniqueOrThrow({ where: { id: episodeId } });
    writeFileSync(
      path.join(resolveFromRoot(env.DATA_DIR), 'm1-gate-episodes.json'),
      JSON.stringify({
        script: { id: script.id, slug: script.slug },
        search: { id: search.id, slug: search.slug },
      }),
    );
  });
});
