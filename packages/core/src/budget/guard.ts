import { type Db, Prisma } from '@tbbe/db';
import type { CostLine } from '../config/pricing';
import { BudgetExceededError } from '../errors';

export interface BudgetHoldRef {
  id: string;
  episodeId: string;
  stageRunId: string | null;
  usd: number;
}

export interface BudgetSummary {
  capUsd: Prisma.Decimal;
  spentUsd: Prisma.Decimal;
  heldUsd: Prisma.Decimal;
}

const usd = (n: Prisma.Decimal) => n.toFixed(4);
const ZERO = new Prisma.Decimal(0);

/**
 * Every paid call goes through here: `charge` before it runs, `record` after.
 *
 * `charge` locks the episode row, so concurrent charges for one episode queue up, and checks
 * spent + open holds + this estimate against the cap. Over the cap it throws
 * BudgetExceededError and nothing is spent; otherwise it reserves the estimate as a hold.
 * `record` writes the actual cost lines and releases the hold in one transaction.
 */
export class BudgetGuard {
  constructor(private readonly db: Db) {}

  async charge(params: {
    episodeId: string;
    stageRunId?: string | null;
    estimateUsd: number;
    description?: string;
  }): Promise<BudgetHoldRef> {
    const estimate = new Prisma.Decimal(params.estimateUsd.toFixed(8));
    return this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ costCapUsd: Prisma.Decimal }[]>`
        SELECT "costCapUsd" FROM "Episode" WHERE id = ${params.episodeId} FOR UPDATE`;
      const cap = rows[0]?.costCapUsd;
      if (cap === undefined) throw new Error(`Episode ${params.episodeId} not found`);
      const spent = await tx.costEntry.aggregate({
        where: { episodeId: params.episodeId },
        _sum: { usd: true },
      });
      const held = await tx.budgetHold.aggregate({
        where: { episodeId: params.episodeId, releasedAt: null },
        _sum: { usd: true },
      });
      const spentUsd = spent._sum.usd ?? ZERO;
      const heldUsd = held._sum.usd ?? ZERO;
      const capUsd = new Prisma.Decimal(cap);
      if (spentUsd.plus(heldUsd).plus(estimate).greaterThan(capUsd)) {
        throw new BudgetExceededError({
          episodeId: params.episodeId,
          capUsd: usd(capUsd),
          spentUsd: usd(spentUsd),
          heldUsd: usd(heldUsd),
          estimateUsd: usd(estimate),
        });
      }
      const hold = await tx.budgetHold.create({
        data: {
          episodeId: params.episodeId,
          stageRunId: params.stageRunId ?? null,
          usd: estimate,
          description: params.description ?? null,
        },
      });
      return {
        id: hold.id,
        episodeId: hold.episodeId,
        stageRunId: hold.stageRunId,
        usd: params.estimateUsd,
      };
    });
  }

  /** Writes the actual cost lines and releases the hold. */
  async record(hold: BudgetHoldRef, lines: readonly CostLine[]): Promise<void> {
    await this.db.$transaction([
      this.db.costEntry.createMany({
        data: lines.map((line) => ({
          episodeId: hold.episodeId,
          stageRunId: hold.stageRunId,
          provider: line.provider,
          model: line.model,
          unit: line.unit,
          quantity: new Prisma.Decimal(line.quantity),
          usd: new Prisma.Decimal(line.usd.toFixed(8)),
        })),
      }),
      this.db.budgetHold.updateMany({
        where: { id: hold.id, releasedAt: null },
        data: { releasedAt: new Date() },
      }),
    ]);
  }

  /** Releases a hold without recording cost (the call failed before spending). */
  async release(hold: BudgetHoldRef): Promise<void> {
    await this.db.budgetHold.updateMany({
      where: { id: hold.id, releasedAt: null },
      data: { releasedAt: new Date() },
    });
  }

  /** Releases every open hold of a run (used when a run fails or is found interrupted). */
  async releaseForRun(stageRunId: string): Promise<number> {
    const result = await this.db.budgetHold.updateMany({
      where: { stageRunId, releasedAt: null },
      data: { releasedAt: new Date() },
    });
    return result.count;
  }

  /** Total quantity recorded today (since `since`) for a cost unit, across all episodes. */
  async unitTotalSince(unit: string, since: Date): Promise<number> {
    const result = await this.db.costEntry.aggregate({
      where: { unit, createdAt: { gte: since } },
      _sum: { quantity: true },
    });
    return result._sum.quantity?.toNumber() ?? 0;
  }

  async summary(episodeId: string): Promise<BudgetSummary> {
    const [episode, spent, held] = await Promise.all([
      this.db.episode.findUniqueOrThrow({ where: { id: episodeId }, select: { costCapUsd: true } }),
      this.db.costEntry.aggregate({ where: { episodeId }, _sum: { usd: true } }),
      this.db.budgetHold.aggregate({ where: { episodeId, releasedAt: null }, _sum: { usd: true } }),
    ]);
    return {
      capUsd: episode.costCapUsd,
      spentUsd: spent._sum.usd ?? ZERO,
      heldUsd: held._sum.usd ?? ZERO,
    };
  }
}
