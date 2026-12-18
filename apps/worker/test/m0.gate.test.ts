import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createLogger, parseEnv, resolveFromRoot } from '@tbbe/core';
import type { Episode, StageRun } from '@tbbe/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ManagedProcess } from '../../../test/setup/processes';
import { createOrchestrator, type Orchestrator } from '../src/orchestrator';
import { executions, reuses, waitFor, waitForStatus } from './helpers';

/**
 * Milestone 0 gate (BUILD_BRIEF.md), automated part. The worker runs as a real child process so
 * it can be SIGKILLed mid-stage. Short queue timings (2 s lock, 1 s stall check, 200 ms
 * backoff) keep the run under a minute. The web gate (apps/web/test) then checks the dashboard
 * shows all of this, reading the episodes recorded in gate-episodes.json.
 */

const env = parseEnv(process.env);
const dataDir = resolveFromRoot(env.DATA_DIR);
const workerEnv = {
  ...process.env,
  QUEUE_LOCK_DURATION_MS: '2000',
  QUEUE_STALLED_INTERVAL_MS: '1000',
  RETRY_BASE_DELAY_MS: '200',
  LOG_LEVEL: 'info',
  LOG_PRETTY: 'false',
};
const startWorker = (label: string) =>
  new ManagedProcess(label, 'apps/worker/src/main.ts', { env: workerEnv });

describe('Milestone 0 gate', () => {
  let orchestrator: Orchestrator;
  let first: ManagedProcess;
  let second: ManagedProcess | undefined;
  let ok: Episode;
  let budget: Episode;
  let beforeKill: { a: StageRun[]; b: StageRun[]; costEntries: number };
  let killedAt: Date;

  beforeAll(async () => {
    // The gate storage folder is emptied once by test/setup/reset-gate-data.ts.
    mkdirSync(dataDir, { recursive: true });
    orchestrator = createOrchestrator(env, { logger: createLogger({ level: 'silent' }) });
    first = startWorker('worker 1');
    await first.waitForLog('worker started');
  });

  afterAll(async () => {
    await first?.stop();
    await second?.stop();
    await orchestrator?.close();
  });

  it('1. a test episode runs three dummy stages, A → B → C', async () => {
    const { engine, db } = orchestrator;
    ok = await engine.createEpisode({
      slug: `gate-ok-${Date.now()}`,
      workingTitle: 'M0 gate: A → B → C, retry, crash, resume',
      company: 'Selftest',
      pipeline: 'selftest',
      costCapUsd: 10,
      params: { failBOnFirstAttempt: true, cDurationMs: 6000, label: 'gate-ok' },
    });
    await engine.startEpisode(ok.id);
    // C is running: A and B are done, in order.
    await waitFor('selftest.c to be running', async () =>
      (await executions(db, ok.id, 'selftest.c')).find((r) => r.status === 'running'),
    );
    const [a] = await executions(db, ok.id, 'selftest.a');
    const b = await executions(db, ok.id, 'selftest.b');
    const [c] = await executions(db, ok.id, 'selftest.c');
    expect(a?.status).toBe('succeeded');
    expect(b.at(-1)?.status).toBe('succeeded');
    expect(a!.finishedAt! <= b[0]!.startedAt!).toBe(true);
    expect(b.at(-1)!.finishedAt! <= c!.startedAt!).toBe(true);
    expect((await db.episode.findUniqueOrThrow({ where: { id: ok.id } })).status).toBe(
      'selftest_c_running',
    );
  });

  it('2. B throws a retryable error on its first attempt, then succeeds on retry', async () => {
    const b = await executions(orchestrator.db, ok.id, 'selftest.b');
    expect(b.map((r) => [r.attempt, r.status])).toEqual([
      [1, 'failed'],
      [2, 'succeeded'],
    ]);
    expect(b[0]?.error).toMatch(/^RetryableError: Simulated HTTP 503/);
    expect(b[0]?.error).toMatch(/will retry/);
  });

  it('3. killing the worker while C runs: on restart only C re-runs; A and B are reused by key', async () => {
    const { db } = orchestrator;
    beforeKill = {
      a: await executions(db, ok.id, 'selftest.a'),
      b: await executions(db, ok.id, 'selftest.b'),
      costEntries: await db.costEntry.count({ where: { episodeId: ok.id } }),
    };
    killedAt = new Date();
    first.kill('SIGKILL');
    await first.exited;
    const [orphan] = await executions(db, ok.id, 'selftest.c');
    expect(orphan?.status).toBe('running'); // the dead worker never finished it

    second = startWorker('worker 2');
    await waitForStatus(db, ok.id, 'completed', 60_000).catch((error: Error) => {
      throw new Error(`${error.message}\n--- worker 2 log ---\n${second?.tail()}`);
    });

    // A and B did not run again...
    const a = await executions(db, ok.id, 'selftest.a');
    const b = await executions(db, ok.id, 'selftest.b');
    expect(a.map((r) => r.id)).toEqual(beforeKill.a.map((r) => r.id));
    expect(b.map((r) => r.id)).toEqual(beforeKill.b.map((r) => r.id));
    // ...they were reused from their idempotency keys on restart...
    const [aReuse] = await reuses(db, ok.id, 'selftest.a');
    const [bReuse] = await reuses(db, ok.id, 'selftest.b');
    expect(aReuse).toMatchObject({ reusedFromId: a[0]!.id, idempotencyKey: a[0]!.idempotencyKey });
    expect(bReuse).toMatchObject({ reusedFromId: b[1]!.id, idempotencyKey: b[1]!.idempotencyKey });
    expect(aReuse!.createdAt > killedAt).toBe(true);
    // ...and only C ran again: the killed attempt is marked interrupted.
    const c = await executions(db, ok.id, 'selftest.c');
    expect(c.map((r) => [r.attempt, r.status])).toEqual([
      [1, 'failed'],
      [2, 'succeeded'],
    ]);
    expect(c[0]?.error).toMatch(/^Interrupted: the worker stopped/);
    expect(c[0]?.idempotencyKey).toBe(c[1]?.idempotencyKey);
    const output = JSON.parse((await orchestrator.storage.get(c[1]!.outputRef!)).toString());
    expect(output).toMatchObject({ bChecked: true, cRanForMs: 6000 });
    expect(second.messages()).toEqual(
      expect.arrayContaining(['reused succeeded run (same key)', 'found interrupted attempt']),
    );
    // Reuse cost nothing.
    expect(await db.costEntry.count({ where: { episodeId: ok.id } })).toBe(beforeKill.costEntries);
  });

  it('4. a dummy paid call records a CostEntry; a second episode with a $0.01 cap pauses with paused_budget', async () => {
    const { engine, db } = orchestrator;
    const [aRun] = await executions(db, ok.id, 'selftest.a');
    const entries = await db.costEntry.findMany({
      where: { episodeId: ok.id },
      orderBy: { unit: 'asc' },
    });
    expect(
      entries.map((e) => [
        e.stageRunId,
        e.provider,
        e.model,
        e.unit,
        e.quantity.toNumber(),
        e.usd.toNumber(),
      ]),
    ).toEqual([
      [aRun!.id, 'mock', 'claude-sonnet-5-5', 'input_tokens', 1200, 0.0024],
      [aRun!.id, 'mock', 'claude-sonnet-5-5', 'output_tokens', 300, 0.003],
    ]);

    budget = await engine.createEpisode({
      slug: `gate-budget-${Date.now()}`,
      workingTitle: 'M0 gate: $0.01 cap pauses before spending',
      company: 'Selftest',
      pipeline: 'selftest',
      costCapUsd: 0.01,
      params: { failBOnFirstAttempt: false, cDurationMs: 0, label: 'gate-budget' },
    });
    await engine.startEpisode(budget.id);
    await waitForStatus(db, budget.id, 'paused_budget');
    const [paused] = await executions(db, budget.id, 'selftest.a');
    expect(paused?.status).toBe('paused_budget');
    expect(paused?.error).toMatch(
      /Budget cap reached: .* would exceed the \$0\.0100 cap\. Paused before spending\./,
    );
    expect(paused?.outputRef).toBeNull();
    expect(await db.costEntry.count({ where: { episodeId: budget.id } })).toBe(0);
    expect(await db.budgetHold.count({ where: { episodeId: budget.id, releasedAt: null } })).toBe(
      0,
    );
    expect(await executions(db, budget.id, 'selftest.b')).toHaveLength(0);

    // Hand the episodes to the web gate, which checks the dashboard shows all of the above.
    writeFileSync(
      path.join(dataDir, 'gate-episodes.json'),
      JSON.stringify(
        { ok: { id: ok.id, slug: ok.slug }, budget: { id: budget.id, slug: budget.slug } },
        null,
        2,
      ),
    );
  });
});
