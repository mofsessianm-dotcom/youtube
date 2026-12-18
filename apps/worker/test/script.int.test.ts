import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createLogger,
  loadScript,
  parseEnv,
  saveScriptEdit,
  scriptLintOutputSchema,
  startTopicSearch,
  topicScoreOutputSchema,
} from '@tbbe/core';
import type { Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearTestData } from '../../../test/setup/reset-test-infra';
import { createOrchestrator, type Orchestrator } from '../src/orchestrator';
import { startWorker } from '../src/worker';
import { executions, waitFor, waitForStatus } from './helpers';

describe('script stages: draft, fact-check, revise, lint, gate (mock providers)', () => {
  let dataDir: string;
  let orchestrator: Orchestrator;
  let worker: Worker;
  let episodeId: string;

  async function latestLint() {
    const run = await waitFor('gate.script to be waiting', async () =>
      orchestrator.db.stageRun.findFirst({
        where: { episodeId, stage: 'gate.script', status: 'awaiting_approval' },
        orderBy: { createdAt: 'desc' },
      }),
    );
    return scriptLintOutputSchema.parse(
      JSON.parse((await orchestrator.storage.get(run.inputRef!)).toString()),
    );
  }

  beforeAll(async () => {
    // Past topics shape discovery: start from an empty database, whatever ran before.
    await clearTestData();
    dataDir = mkdtempSync(path.join(os.tmpdir(), 'tbbe-script-'));
    const env = parseEnv({ ...process.env, DATA_DIR: dataDir, RETRY_BASE_DELAY_MS: '50' });
    orchestrator = createOrchestrator(env, { logger: createLogger({ level: 'silent' }) });
    worker = startWorker(orchestrator);
    await worker.waitUntilReady();
    const { engine, db, storage } = orchestrator;
    const episode = await startTopicSearch(engine, db, {
      mode: 'topic',
      topic: 'one bet that saved a company',
    });
    episodeId = episode.id;
    await waitForStatus(db, episodeId, 'awaiting_topic_approval', 60_000);
    const gateRun = await db.stageRun.findFirstOrThrow({
      where: { episodeId, stage: 'gate.topic', status: 'awaiting_approval' },
    });
    const { shortlist } = topicScoreOutputSchema.parse(
      JSON.parse((await storage.get(gateRun.inputRef!)).toString()),
    );
    const acme = shortlist.find((s) => s.company === 'Acme Widgets');
    expect(acme, 'Acme Widgets (public, ticker ACME) should be shortlisted').toBeDefined();
    await engine.decideGate({
      episodeId,
      gate: 'gate.topic',
      decision: 'approved',
      payload: { candidateId: acme!.id },
    });
    await waitForStatus(db, episodeId, 'awaiting_script_approval', 120_000);
  }, 180_000);

  afterAll(async () => {
    await worker.close();
    await orchestrator.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('drafts a script whose planted unsupported claim the fact-check contradicts', async () => {
    const { db } = orchestrator;
    const v1 = await db.scriptVersion.findFirstOrThrow({
      where: { episodeId, version: 1 },
      include: { claims: true },
    });
    expect(v1.author).toBe('ai');
    const planted = v1.claims.find((c) => c.key === 'c99')!;
    expect(planted.verdict).toBe('contradicted');
    expect(planted.verifierNote).toMatch(/does not contain 9.9/);
    expect(v1.claims.filter((c) => c.key !== 'c99').every((c) => c.verdict === 'supported')).toBe(
      true,
    );
    // Every claim links to excerpts of this episode, never to a bare URL.
    const links = await db.claimExcerpt.findMany({
      where: { claim: { scriptVersionId: v1.id } },
      include: { excerpt: { include: { source: true } } },
    });
    expect(links.length).toBeGreaterThanOrEqual(v1.claims.length);
    expect(links.every((l) => l.excerpt.source.episodeId === episodeId)).toBe(true);
  });

  it('revise cuts the unsupported claim, re-checking only what changed', async () => {
    const { db } = orchestrator;
    const v2 = await loadScript(
      db,
      (await db.scriptVersion.findFirstOrThrow({ where: { episodeId, version: 2 } })).id,
    );
    expect(v2.version.author).toBe('ai');
    expect(v2.claims.some((c) => c.key === 'c99')).toBe(false);
    expect(v2.claims.every((c) => c.verdict === 'supported')).toBe(true);
    const [revise] = await executions(db, episodeId, 'script.revise');
    // The revision's unchanged claims reused their verdicts: the only model calls are the revision itself.
    const reviseCalls = await db.costEntry.count({
      where: { stageRunId: revise!.id, unit: 'input_tokens' },
    });
    expect(reviseCalls).toBe(1);
  });

  it('lint passes and the episode waits at gate.script', async () => {
    const lint = await latestLint();
    expect(lint.failures).toEqual([]);
    expect(lint.passed).toBe(true);
    expect(lint.wordCount).toBeGreaterThanOrEqual(1500);
    expect(lint.wordCount).toBeLessThanOrEqual(1800);
    expect(lint.coldOpenSeconds).toBeLessThanOrEqual(30);
  });

  it('a saved edit becomes a human version, re-checked and linted without re-asking the model', async () => {
    const { db, engine, config } = orchestrator;
    const before = await latestLint();
    const current = await loadScript(db, before.scriptVersionId);
    const framing = current.body.beats.flatMap((b) => b.paragraphs).find((p) => !p.factual)!;
    const callsBefore = await db.costEntry.count({ where: { episodeId, unit: 'input_tokens' } });
    const saved = await saveScriptEdit({ db, engine, writing: config.writing }, episodeId, {
      basedOnVersionId: before.scriptVersionId,
      paragraphs: [{ id: framing.id, text: `${framing.text} The room went quiet.` }],
      claims: [],
    });
    expect(saved).not.toBeNull();
    await waitFor('the edited version to reach the gate', async () =>
      (await latestLint()).scriptVersionId === saved!.scriptVersionId ? true : null,
    );
    const edited = await db.scriptVersion.findUniqueOrThrow({
      where: { id: saved!.scriptVersionId },
      include: { claims: true },
    });
    expect(edited.author).toBe('human');
    expect(edited.claims.every((c) => c.verdict === 'supported')).toBe(true);
    expect(await db.costEntry.count({ where: { episodeId, unit: 'input_tokens' } })).toBe(
      callsBefore,
    );
    await expect(
      saveScriptEdit({ db, engine, writing: config.writing }, episodeId, {
        basedOnVersionId: before.scriptVersionId,
        paragraphs: [],
        claims: [],
      }),
    ).rejects.toThrow(/changed since you opened it/);
  });

  it('requesting changes sends the notes to script.revise and returns to the gate', async () => {
    const { db, engine } = orchestrator;
    const before = await latestLint();
    await engine.decideGate({
      episodeId,
      gate: 'gate.script',
      decision: 'changes_requested',
      notes: 'End on the lesson.',
    });
    await waitFor('a revised version at the gate', async () =>
      (await latestLint()).scriptVersionId !== before.scriptVersionId ? true : null,
    );
    const revised = await loadScript(db, (await latestLint()).scriptVersionId);
    expect(revised.version.author).toBe('ai');
    expect(revised.body.beats.at(-1)!.paragraphs.at(-1)!.text).toBe(
      'That is the lesson this story leaves behind.',
    );
    expect(await executions(db, episodeId, 'script.draft')).toHaveLength(1);
  });

  it('approving locks the version and completes the episode, within the Claude budget', async () => {
    const { db, engine } = orchestrator;
    const lint = await latestLint();
    await engine.decideGate({ episodeId, gate: 'gate.script', decision: 'approved' });
    await waitForStatus(db, episodeId, 'completed');
    const episode = await db.episode.findUniqueOrThrow({ where: { id: episodeId } });
    expect(episode.approvedScriptVersionId).toBe(lint.scriptVersionId);
    expect(
      (await db.scriptVersion.findUniqueOrThrow({ where: { id: lint.scriptVersionId } })).status,
    ).toBe('approved');
    const claude = await db.costEntry.aggregate({
      where: { episodeId, model: { startsWith: 'claude-' } },
      _sum: { usd: true },
    });
    expect(claude._sum.usd!.toNumber()).toBeGreaterThan(0);
    expect(claude._sum.usd!.toNumber()).toBeLessThan(8);
  });
});
