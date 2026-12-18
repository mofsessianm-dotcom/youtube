import { createLogger, parseEnv } from '@tbbe/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runLiveSmoke } from '../src/live-smoke';
import { createOrchestrator, type Orchestrator } from '../src/orchestrator';

/** `pnpm live:smoke`'s checks, run against the mock providers: the wiring, not the keys. */
describe('live smoke checks (mock providers)', () => {
  let orchestrator: Orchestrator;

  beforeAll(() => {
    orchestrator = createOrchestrator(parseEnv(process.env), {
      logger: createLogger({ level: 'silent' }),
    });
  });

  afterAll(async () => {
    await orchestrator.close();
  });

  it('makes one call per service and records the paid ones on a smoke episode', async () => {
    const smoke = await runLiveSmoke(orchestrator, { videoId: 'abc123', ticker: 'ACME' });
    expect(smoke.results.map((r) => [r.service, r.ok])).toEqual([
      ['Claude', true],
      ['YouTube', true],
      ['EDGAR', true],
    ]);
    expect(smoke.results[0]!.detail).toContain('replied "OK"');
    const entries = await orchestrator.db.costEntry.findMany({
      where: { episodeId: smoke.episodeId },
    });
    expect(entries.map((e) => e.unit).sort()).toEqual([
      'input_tokens',
      'output_tokens',
      'youtube_quota_units',
    ]);
    expect(entries.every((e) => e.stageRunId === null)).toBe(true);
    expect(smoke.spentUsd).toBeGreaterThan(0);
    expect(smoke.spentUsd).toBeLessThan(0.001);
    const episode = await orchestrator.db.episode.findUniqueOrThrow({
      where: { id: smoke.episodeId },
    });
    expect(episode).toMatchObject({ pipeline: 'smoke', status: 'completed' });
    expect(
      await orchestrator.db.budgetHold.count({
        where: { episodeId: smoke.episodeId, releasedAt: null },
      }),
    ).toBe(0);
  });

  it('reports a failing service without stopping the others', async () => {
    const smoke = await runLiveSmoke(orchestrator, { videoId: 'abc123', ticker: 'NOPE' });
    expect(smoke.results.map((r) => r.ok)).toEqual([true, true, false]);
    expect(smoke.results[2]!.detail).toContain('company_tickers.json has no NOPE');
  });
});
