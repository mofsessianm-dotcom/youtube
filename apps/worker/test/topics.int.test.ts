import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createLogger,
  listPastTopics,
  parseEnv,
  startTopicSearch,
  topicScoreOutputSchema,
  topicSearchParamsSchema,
} from '@tbbe/core';
import type { Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { createOrchestrator, type Orchestrator } from '../src/orchestrator';
import { startWorker } from '../src/worker';
import { waitFor, waitForStatus } from './helpers';

describe('topic search: discover, score, pick (mock providers)', () => {
  let dataDir: string;
  let orchestrator: Orchestrator;
  let worker: Worker;

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), 'tbbe-topics-'));
    const env = parseEnv({ ...process.env, DATA_DIR: dataDir, RETRY_BASE_DELAY_MS: '50' });
    orchestrator = createOrchestrator(env, { logger: createLogger({ level: 'silent' }) });
    worker = startWorker(orchestrator);
    await worker.waitUntilReady();
    // A past episode the channel already made (fictional), which discovery must not repeat.
    const past = await orchestrator.db.episode.create({
      data: {
        slug: `past-${Date.now()}`,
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
    await worker.close();
    await orchestrator.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  let episodeId: string;
  let shortlist: z.infer<typeof topicScoreOutputSchema>['shortlist'];

  it('snapshots past topics, proposes 25 candidates and rejects the repeat of a past episode', async () => {
    const { engine, db } = orchestrator;
    const episode = await startTopicSearch(engine, db, {
      mode: 'themes',
      themes: ['companies that collapsed after one decision'],
    });
    episodeId = episode.id;
    expect(topicSearchParamsSchema.parse(episode.params).pastTopics).toEqual([
      { company: 'Blue Lagoon Ferries', angle: 'the ferry route it abandoned' },
    ]);
    await waitForStatus(db, episodeId, 'awaiting_topic_approval', 60_000);
    const candidates = await db.topicCandidate.findMany({ where: { episodeId } });
    expect(candidates).toHaveLength(25);
    const rejected = candidates.filter((c) => c.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ company: 'Blue Lagoon Ferries' });
    expect(rejected[0]!.rejectReason).toMatch(/^Duplicates a past episode/);
  });

  it('scores every remaining candidate and shortlists the top 5 with evidence', async () => {
    const { db, storage } = orchestrator;
    const scored = await db.topicCandidate.findMany({
      where: { episodeId, status: { in: ['candidate', 'shortlisted'] } },
      orderBy: { totalScore: 'desc' },
    });
    expect(scored).toHaveLength(24);
    for (const c of scored) {
      for (const s of [
        c.demandScore,
        c.gapScore,
        c.sourceabilityScore,
        c.storyScore,
        c.evergreenScore,
        c.totalScore,
      ]) {
        expect(s).toBeGreaterThanOrEqual(0);
        expect(s).toBeLessThanOrEqual(10);
      }
    }
    expect(scored.slice(0, 5).every((c) => c.status === 'shortlisted')).toBe(true);
    expect(scored.slice(5).every((c) => c.status === 'candidate')).toBe(true);

    const acme = scored.find((c) => c.company === 'Acme Widgets')!;
    expect(acme.cik).toBe('0000000001');
    expect(acme.evidence).toMatchObject({ sourceability: { method: 'edgar', annualReports: 1 } });
    const demand = (
      acme.evidence as { demand: { videos: { outlierRatio: number | null; url: string }[] } }
    ).demand;
    expect(demand.videos.length).toBe(15);
    expect(demand.videos.some((v) => typeof v.outlierRatio === 'number')).toBe(true);
    expect(demand.videos[0]!.url).toMatch(/^https:\/\/www\.youtube\.com\/watch\?v=/);
    const webScored = scored.filter(
      (c) => (c.evidence as { sourceability: { method: string } }).sourceability.method === 'web',
    );
    expect(webScored.length).toBeGreaterThan(0);
    // Wikipedia is never counted as a source.
    const webSources = (webScored[0]!.evidence as { sourceability: { sources: { url: string }[] } })
      .sourceability.sources;
    expect(webSources.some((s) => s.url.includes('wikipedia'))).toBe(false);

    const gateRun = await db.stageRun.findFirstOrThrow({
      where: { episodeId, stage: 'gate.topic', status: 'awaiting_approval' },
    });
    shortlist = topicScoreOutputSchema.parse(
      JSON.parse((await storage.get(gateRun.inputRef!)).toString()),
    ).shortlist;
    expect(shortlist.map((s) => s.id)).toEqual(scored.slice(0, 5).map((c) => c.id));
  });

  it('records the cost and quota of each step', async () => {
    const { db } = orchestrator;
    const byUnit = await db.costEntry.groupBy({
      by: ['unit'],
      where: { episodeId },
      _sum: { quantity: true },
    });
    const units = Object.fromEntries(byUnit.map((u) => [u.unit, u._sum.quantity?.toNumber()]));
    expect(units.youtube_search_calls).toBe(24);
    expect(units.youtube_quota_units).toBeGreaterThan(24);
    expect(units.web_search_requests).toBeGreaterThan(0);
    expect(units.input_tokens).toBeGreaterThan(0);
    const spent = await db.costEntry.aggregate({ where: { episodeId }, _sum: { usd: true } });
    expect(spent._sum.usd!.toNumber()).toBeGreaterThan(0);
    expect(spent._sum.usd!.toNumber()).toBeLessThan(1);
  });

  it('refuses a pick that is not on the shortlist', async () => {
    await expect(
      orchestrator.engine.decideGate({
        episodeId,
        gate: 'gate.topic',
        decision: 'approved',
        payload: { candidateId: 'not-a-candidate' },
      }),
    ).rejects.toThrow(/not on this episode's shortlist/);
    const episode = await orchestrator.db.episode.findUniqueOrThrow({ where: { id: episodeId } });
    expect(episode.status).toBe('awaiting_topic_approval');
  });

  it('picking a topic turns the search into that episode and moves on to research', async () => {
    const { engine, db } = orchestrator;
    const pick = shortlist[1]!;
    await engine.decideGate({
      episodeId,
      gate: 'gate.topic',
      decision: 'approved',
      payload: { candidateId: pick.id },
    });
    const episode = await db.episode.findUniqueOrThrow({ where: { id: episodeId } });
    expect(episode.company).toBe(pick.company);
    expect(episode.workingTitle).toBe(`${pick.company}: ${pick.angle}`);
    expect(episode.slug).toMatch(new RegExp(`-${episodeId.slice(-6)}$`));
    expect((await db.topicCandidate.findUniqueOrThrow({ where: { id: pick.id } })).status).toBe(
      'picked',
    );
    await waitFor('research.plan to be queued', async () =>
      db.stageRun.findFirst({ where: { episodeId, stage: 'research.plan' } }),
    );
    expect(await listPastTopics(db)).toContainEqual({ company: pick.company, angle: pick.angle });
  });
});
