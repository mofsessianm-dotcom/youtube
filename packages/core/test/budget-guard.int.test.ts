import { createDb } from '@tbbe/db';
import { afterAll, describe, expect, it } from 'vitest';
import { BudgetGuard } from '../src/budget/guard';
import { BudgetExceededError } from '../src/errors';

const db = createDb(process.env.DATABASE_URL!);
const guard = new BudgetGuard(db);
afterAll(() => db.$disconnect());

let n = 0;
const episode = (costCapUsd: number) =>
  db.episode.create({
    data: { slug: `budget-${Date.now()}-${n++}`, workingTitle: 'Budget test', costCapUsd },
  });

describe('budget guard (Postgres)', () => {
  it('lets only one of two concurrent charges through when both would not fit', async () => {
    const ep = await episode(0.05);
    const results = await Promise.allSettled([
      guard.charge({ episodeId: ep.id, estimateUsd: 0.03 }),
      guard.charge({ episodeId: ep.id, estimateUsd: 0.03 }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected?.reason).toBeInstanceOf(BudgetExceededError);
  });

  it('records actual cost, releases the hold, and counts spend against later charges', async () => {
    const ep = await episode(0.05);
    const hold = await guard.charge({ episodeId: ep.id, estimateUsd: 0.04 });
    await guard.record(hold, [
      {
        provider: 'mock',
        model: 'claude-sonnet-5-5',
        unit: 'input_tokens',
        quantity: 1000,
        usd: 0.002,
      },
      {
        provider: 'mock',
        model: 'claude-sonnet-5-5',
        unit: 'output_tokens',
        quantity: 2000,
        usd: 0.02,
      },
    ]);
    const summary = await guard.summary(ep.id);
    expect(summary.spentUsd.toNumber()).toBeCloseTo(0.022, 8);
    expect(summary.heldUsd.toNumber()).toBe(0);
    expect(await db.costEntry.count({ where: { episodeId: ep.id } })).toBe(2);
    await expect(guard.charge({ episodeId: ep.id, estimateUsd: 0.03 })).rejects.toBeInstanceOf(
      BudgetExceededError,
    );
    await expect(guard.charge({ episodeId: ep.id, estimateUsd: 0.02 })).resolves.toBeDefined();
  });

  it('refuses a charge over a $0.01 cap before anything is spent', async () => {
    const ep = await episode(0.01);
    const error = await guard
      .charge({ episodeId: ep.id, estimateUsd: 0.0201 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BudgetExceededError);
    expect((error as Error).message).toMatch(/\$0\.0100 cap/);
    expect(await db.budgetHold.count({ where: { episodeId: ep.id } })).toBe(0);
  });
});
