import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createDefaultRegistry,
  createLogger,
  defineStage,
  gateStage,
  parseEnv,
  RetryableError,
  type StageRegistry,
} from '@tbbe/core';
import type { Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createOrchestrator, type Orchestrator } from '../src/orchestrator';
import { startWorker } from '../src/worker';
import { executions, waitFor, waitForStatus } from './helpers';

/**
 * Engine behaviour against real Postgres and Redis with an in-process BullMQ worker. The test
 * registry swaps the selftest stages for small stages whose behaviour comes from the episode
 * params, so each case can make stage B succeed, fail fast or keep failing.
 */

const paramsSchema = z.object({ mode: z.enum(['ok', 'fatal', 'retryable']).default('ok') });
const aOut = z.object({ mode: paramsSchema.shape.mode, fromA: z.literal(true) });

function testRegistry(): StageRegistry {
  const registry = createDefaultRegistry();
  // Generic pass-through gates: the real ones expect a topic shortlist or a lint report.
  registry.replace(gateStage('gate.topic'));
  registry.replace(gateStage('gate.script'));
  registry.replace(
    defineStage({
      name: 'selftest.a',
      version: 1,
      milestone: 0,
      inputSchema: paramsSchema,
      outputSchema: aOut,
      run: async (ctx) => ({ mode: ctx.input.mode, fromA: true as const }),
    }),
  );
  registry.replace(
    defineStage({
      name: 'selftest.b',
      version: 1,
      milestone: 0,
      inputSchema: aOut,
      outputSchema: z.object({ fromB: z.literal(true) }),
      run: async (ctx) => {
        if (ctx.input.mode === 'fatal') throw new Error('Bad data in the source (not retryable)');
        if (ctx.input.mode === 'retryable')
          throw new RetryableError('HTTP 529 overloaded', { status: 529 });
        return { fromB: true as const };
      },
    }),
  );
  registry.replace(
    defineStage({
      name: 'selftest.c',
      version: 1,
      milestone: 0,
      inputSchema: z.unknown(),
      outputSchema: z.object({ sawInput: z.unknown() }),
      run: async (ctx) => ({ sawInput: ctx.input }),
    }),
  );
  registry.definePipeline({
    name: 'gate-test',
    stages: ['selftest.a', 'gate.topic', 'selftest.c'],
    completeStatus: 'completed',
  });
  registry.definePipeline({
    name: 'fail-test',
    stages: ['selftest.a', 'selftest.b'],
    completeStatus: 'completed',
  });
  return registry;
}

/** A gate whose approval payload picks one option, and a stage that reads requested changes. */
function gateRegistry(): StageRegistry {
  const registry = testRegistry();
  registry.replace(
    defineStage({
      name: 'gate.topic',
      version: 1,
      milestone: 1,
      isGate: true,
      inputSchema: aOut,
      outputSchema: z.object({ picked: z.string() }),
      decide: (_input, payload) => ({ picked: z.object({ pick: z.string() }).parse(payload).pick }),
      run: () => Promise.reject(new Error('gate')),
    }),
  );
  registry.replace(
    defineStage({
      name: 'selftest.b',
      version: 1,
      milestone: 0,
      inputSchema: z.object({ from: z.unknown(), notes: z.array(z.string()) }),
      outputSchema: z.object({ appliedNotes: z.array(z.string()) }),
      resolveInput: async (ctx) => ({
        from: ctx.outputs.get(ctx.previousStage!),
        notes: (
          await ctx.db.approval.findMany({
            where: { episodeId: ctx.episode.id, gate: 'script', decision: 'changes_requested' },
            orderBy: { decidedAt: 'asc' },
          })
        ).map((a) => a.notes ?? ''),
      }),
      run: async (ctx) => ({ appliedNotes: ctx.input.notes }),
    }),
  );
  registry.definePipeline({
    name: 'pick-test',
    stages: ['selftest.a', 'gate.topic', 'selftest.c'],
    completeStatus: 'completed',
  });
  registry.definePipeline({
    name: 'revise-test',
    stages: ['selftest.a', 'selftest.b', 'gate.script'],
    completeStatus: 'completed',
  });
  return registry;
}

function testEnv(dataDir: string) {
  return parseEnv({
    ...process.env,
    DATA_DIR: dataDir,
    RETRY_BASE_DELAY_MS: '50',
    QUEUE_LOCK_DURATION_MS: '2000',
    QUEUE_STALLED_INTERVAL_MS: '1000',
  });
}

let counter = 0;
const slug = (prefix: string) => `${prefix}-${Date.now()}-${counter++}`;

describe('engine with a test registry', () => {
  let dataDir: string;
  let orchestrator: Orchestrator;
  let worker: Worker;

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), 'tbbe-int-'));
    orchestrator = createOrchestrator(testEnv(dataDir), {
      registry: testRegistry(),
      logger: createLogger({ level: 'silent' }),
    });
    worker = startWorker(orchestrator);
    await worker.waitUntilReady();
  });

  afterAll(async () => {
    await worker.close();
    await orchestrator.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('stops at gate.topic with awaiting_topic_approval, then continues after approval', async () => {
    const { engine, db } = orchestrator;
    const episode = await engine.createEpisode({
      slug: slug('gate'),
      workingTitle: 'Gate',
      pipeline: 'gate-test',
    });
    await engine.startEpisode(episode.id);
    await waitForStatus(db, episode.id, 'awaiting_topic_approval');
    const gateRun = await db.stageRun.findFirstOrThrow({
      where: { episodeId: episode.id, stage: 'gate.topic' },
    });
    expect(gateRun.status).toBe('awaiting_approval');
    expect(await executions(db, episode.id, 'selftest.c')).toHaveLength(0);

    await engine.decideGate({
      episodeId: episode.id,
      gate: 'gate.topic',
      decision: 'approved',
      notes: 'go',
    });
    await waitForStatus(db, episode.id, 'completed');
    const approval = await db.approval.findFirstOrThrow({ where: { episodeId: episode.id } });
    expect(approval).toMatchObject({
      gate: 'topic',
      decision: 'approved',
      notes: 'go',
      stageRunId: gateRun.id,
    });
    const [c] = await executions(db, episode.id, 'selftest.c');
    expect(c?.status).toBe('succeeded');
    const output = JSON.parse((await orchestrator.storage.get(c!.outputRef!)).toString());
    expect(output).toEqual({ sawInput: { mode: 'ok', fromA: true } });
  });

  it('a rejected gate ends the episode as rejected', async () => {
    const { engine, db } = orchestrator;
    const episode = await engine.createEpisode({
      slug: slug('reject'),
      workingTitle: 'Reject',
      pipeline: 'gate-test',
    });
    await engine.startEpisode(episode.id);
    await waitForStatus(db, episode.id, 'awaiting_topic_approval');
    await engine.decideGate({ episodeId: episode.id, gate: 'gate.topic', decision: 'rejected' });
    await waitForStatus(db, episode.id, 'rejected');
    expect(await executions(db, episode.id, 'selftest.c')).toHaveLength(0);
  });

  it('fails a non-retryable error after one attempt, with a clear message', async () => {
    const { engine, db } = orchestrator;
    const episode = await engine.createEpisode({
      slug: slug('fatal'),
      workingTitle: 'Fatal',
      pipeline: 'fail-test',
      params: { mode: 'fatal' },
    });
    await engine.startEpisode(episode.id);
    await waitForStatus(db, episode.id, 'selftest_b_failed');
    await new Promise((r) => setTimeout(r, 500)); // would-be retries have time to appear
    const runs = await executions(db, episode.id, 'selftest.b');
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: 'failed',
      attempt: 1,
      error: 'Error: Bad data in the source (not retryable)',
    });
  });

  it('retries a retryable error with backoff and stops after 3 attempts', async () => {
    const { engine, db } = orchestrator;
    const episode = await engine.createEpisode({
      slug: slug('retry'),
      workingTitle: 'Retry',
      pipeline: 'fail-test',
      params: { mode: 'retryable' },
    });
    await engine.startEpisode(episode.id);
    await waitForStatus(db, episode.id, 'selftest_b_failed');
    const runs = await executions(db, episode.id, 'selftest.b');
    expect(runs.map((r) => [r.attempt, r.status])).toEqual([
      [1, 'failed'],
      [2, 'failed'],
      [3, 'failed'],
    ]);
    expect(runs[0]?.error).toMatch(/will retry/);
    expect(runs[2]?.error).toBe('RetryableError: HTTP 529 overloaded');
    const gap1 = runs[1]!.startedAt!.getTime() - runs[0]!.finishedAt!.getTime();
    const gap2 = runs[2]!.startedAt!.getTime() - runs[1]!.finishedAt!.getTime();
    expect(gap1).toBeGreaterThanOrEqual(40);
    expect(gap2).toBeGreaterThanOrEqual(90);
  });
});

describe('gate decisions', () => {
  let dataDir: string;
  let orchestrator: Orchestrator;
  let worker: Worker;

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), 'tbbe-int-'));
    orchestrator = createOrchestrator(testEnv(dataDir), {
      registry: gateRegistry(),
      logger: createLogger({ level: 'silent' }),
    });
    worker = startWorker(orchestrator);
    await worker.waitUntilReady();
  });

  afterAll(async () => {
    await worker.close();
    await orchestrator.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("an approval's payload becomes the gate's output", async () => {
    const { engine, db } = orchestrator;
    const episode = await engine.createEpisode({
      slug: slug('pick'),
      workingTitle: 'Pick',
      pipeline: 'pick-test',
    });
    await engine.startEpisode(episode.id);
    await waitForStatus(db, episode.id, 'awaiting_topic_approval');
    await engine.decideGate({
      episodeId: episode.id,
      gate: 'gate.topic',
      decision: 'approved',
      payload: { pick: 'netflix-dvd' },
    });
    await waitForStatus(db, episode.id, 'completed');
    const [c] = await executions(db, episode.id, 'selftest.c');
    const output = JSON.parse((await orchestrator.storage.get(c!.outputRef!)).toString());
    expect(output).toEqual({ sawInput: { picked: 'netflix-dvd' } });
  });

  it('requesting changes re-runs only the stage that reads them, then stops at the gate again', async () => {
    const { engine, db } = orchestrator;
    const episode = await engine.createEpisode({
      slug: slug('revise'),
      workingTitle: 'Revise',
      pipeline: 'revise-test',
    });
    await engine.startEpisode(episode.id);
    await waitForStatus(db, episode.id, 'awaiting_script_approval');
    await expect(
      engine.decideGate({
        episodeId: episode.id,
        gate: 'gate.script',
        decision: 'changes_requested',
      }),
    ).rejects.toThrow(/notes/);

    await engine.decideGate({
      episodeId: episode.id,
      gate: 'gate.script',
      decision: 'changes_requested',
      notes: 'Shorter cold open',
    });
    await waitFor('selftest.b to run again', async () =>
      (await executions(db, episode.id, 'selftest.b')).length === 2 ? true : null,
    );
    await waitForStatus(db, episode.id, 'awaiting_script_approval');
    expect(await executions(db, episode.id, 'selftest.a')).toHaveLength(1);
    const b = await executions(db, episode.id, 'selftest.b');
    const output = JSON.parse((await orchestrator.storage.get(b[1]!.outputRef!)).toString());
    expect(output).toEqual({ appliedNotes: ['Shorter cold open'] });

    await engine.decideGate({ episodeId: episode.id, gate: 'gate.script', decision: 'approved' });
    await waitForStatus(db, episode.id, 'completed');
    const approvals = await db.approval.findMany({
      where: { episodeId: episode.id },
      orderBy: { decidedAt: 'asc' },
    });
    expect(approvals.map((a) => a.decision)).toEqual(['changes_requested', 'approved']);
  });
});

describe('budget pause and resume (default selftest stages)', () => {
  let dataDir: string;
  let orchestrator: Orchestrator;
  let worker: Worker;

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), 'tbbe-int-'));
    orchestrator = createOrchestrator(testEnv(dataDir), {
      logger: createLogger({ level: 'silent' }),
    });
    worker = startWorker(orchestrator);
    await worker.waitUntilReady();
  });

  afterAll(async () => {
    await worker.close();
    await orchestrator.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('pauses before spending, then resumes once the cap is raised', async () => {
    const { engine, db } = orchestrator;
    const episode = await engine.createEpisode({
      slug: slug('budget'),
      workingTitle: 'Budget',
      pipeline: 'selftest',
      costCapUsd: 0.01,
      params: { failBOnFirstAttempt: false, cDurationMs: 0 },
    });
    await engine.startEpisode(episode.id);
    await waitForStatus(db, episode.id, 'paused_budget');
    expect(await db.costEntry.count({ where: { episodeId: episode.id } })).toBe(0);
    expect(await db.budgetHold.count({ where: { episodeId: episode.id, releasedAt: null } })).toBe(
      0,
    );

    await engine.setCostCap(episode.id, 1);
    await engine.resume(episode.id);
    await waitForStatus(db, episode.id, 'completed');
    const a = await executions(db, episode.id, 'selftest.a');
    expect(a.map((r) => [r.attempt, r.status])).toEqual([
      [1, 'paused_budget'],
      [2, 'succeeded'],
    ]);
    expect(await db.costEntry.count({ where: { episodeId: episode.id } })).toBe(2);
  });

  it('re-running a finished episode reuses every stage and spends nothing', async () => {
    const { engine, db } = orchestrator;
    const episode = await engine.createEpisode({
      slug: slug('rerun'),
      workingTitle: 'Rerun',
      pipeline: 'selftest',
      params: { failBOnFirstAttempt: false, cDurationMs: 0 },
    });
    await engine.startEpisode(episode.id);
    await waitForStatus(db, episode.id, 'completed');
    const costBefore = await db.costEntry.count({ where: { episodeId: episode.id } });
    await db.episode.update({ where: { id: episode.id }, data: { status: 'created' } });
    const result = await engine.startEpisode(episode.id);
    expect(result).toEqual({ state: 'complete' });
    await waitFor('reuse rows', async () =>
      (await db.stageRun.count({
        where: { episodeId: episode.id, reusedFromId: { not: null } },
      })) === 3
        ? true
        : null,
    );
    expect(await db.costEntry.count({ where: { episodeId: episode.id } })).toBe(costBefore);
    for (const stage of ['selftest.a', 'selftest.b', 'selftest.c']) {
      expect(await executions(db, episode.id, stage)).toHaveLength(1);
    }
  });
});
