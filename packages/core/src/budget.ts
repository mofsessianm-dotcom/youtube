import { costEntries, episodes, eq, sql, type CostEntry, type Database } from "@tbbe/db";
import { BudgetExceededError, FatalError } from "./errors";

export interface CostRecord {
  provider: string;
  model?: string | null;
  unit: string;
  quantity: number;
  usd: number;
}

/** Budget operations scoped to one stage run. Every paid call goes through charge() then record(). */
export interface EpisodeBudget {
  /** Throws BudgetExceededError if spend so far plus the estimate would pass the episode cap. */
  charge(estimateUsd: number): Promise<void>;
  record(entry: CostRecord): Promise<void>;
  spentUsd(): Promise<number>;
}

const EPSILON = 1e-9;

export class BudgetService {
  constructor(private readonly db: Database) {}

  async spentUsd(episodeId: string): Promise<number> {
    const [row] = await this.db
      .select({ total: sql<string>`coalesce(sum(${costEntries.usd}), 0)` })
      .from(costEntries)
      .where(eq(costEntries.episodeId, episodeId));
    return Number(row?.total ?? 0);
  }

  /**
   * Checks the cap inside a transaction that locks the episode row, so two charges
   * for the same episode are evaluated one after the other.
   */
  async charge(episodeId: string, estimateUsd: number): Promise<void> {
    if (!Number.isFinite(estimateUsd) || estimateUsd < 0) {
      throw new FatalError(`Invalid cost estimate: ${estimateUsd}`);
    }
    await this.db.transaction(async (tx) => {
      const [episode] = await tx
        .select({ cap: episodes.costCapUsd })
        .from(episodes)
        .where(eq(episodes.id, episodeId))
        .for("update");
      if (!episode) throw new FatalError(`Episode ${episodeId} not found`);
      const [row] = await tx
        .select({ total: sql<string>`coalesce(sum(${costEntries.usd}), 0)` })
        .from(costEntries)
        .where(eq(costEntries.episodeId, episodeId));
      const spent = Number(row?.total ?? 0);
      if (spent + estimateUsd > episode.cap + EPSILON) {
        throw new BudgetExceededError(episodeId, episode.cap, spent, estimateUsd);
      }
    });
  }

  async record(episodeId: string, stageRunId: string | null, entry: CostRecord): Promise<CostEntry> {
    if (!Number.isFinite(entry.usd) || entry.usd < 0) throw new FatalError(`Invalid cost: ${entry.usd}`);
    const [row] = await this.db
      .insert(costEntries)
      .values({
        episodeId,
        stageRunId,
        provider: entry.provider,
        model: entry.model ?? null,
        unit: entry.unit,
        quantity: entry.quantity,
        usd: entry.usd,
      })
      .returning();
    return row!;
  }

  forRun(episodeId: string, stageRunId: string | null): EpisodeBudget {
    return {
      charge: (estimateUsd) => this.charge(episodeId, estimateUsd),
      record: async (entry) => {
        await this.record(episodeId, stageRunId, entry);
      },
      spentUsd: () => this.spentUsd(episodeId),
    };
  }
}
