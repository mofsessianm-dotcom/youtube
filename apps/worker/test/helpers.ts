import { setTimeout as sleep } from 'node:timers/promises';
import type { Db } from '@tbbe/db';

/** Polls until `check` returns a truthy value, or fails with the last value seen. */
export async function waitFor<T>(
  description: string,
  check: () => Promise<T | null | undefined | false>,
  { timeoutMs = 30_000, intervalMs = 100 } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    last = value;
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out after ${timeoutMs} ms waiting for ${description} (last: ${String(last)})`,
  );
}

/**
 * Polls until the episode reaches `status`. Fails at once, with the failed run's error, if the
 * episode ends somewhere else first (a final stage failure, a budget pause, a rejection), so a
 * broken stage reads as its own error rather than a timeout.
 */
export function waitForStatus(db: Db, episodeId: string, status: string, timeoutMs = 30_000) {
  return waitFor(
    `episode ${episodeId} to reach ${status}`,
    async () => {
      const episode = await db.episode.findUniqueOrThrow({ where: { id: episodeId } });
      if (episode.status === status) return episode;
      const stuck =
        episode.status.endsWith('_failed') ||
        episode.status === 'paused_budget' ||
        episode.status === 'rejected';
      if (stuck) {
        const run = await db.stageRun.findFirst({
          where: { episodeId, status: { in: ['failed', 'paused_budget'] } },
          orderBy: { createdAt: 'desc' },
        });
        throw new Error(
          `Episode ${episodeId} reached ${episode.status} while waiting for ${status}` +
            (run
              ? `: ${run.stage} attempt ${run.attempt}: ${run.error ?? 'no error recorded'}`
              : ''),
        );
      }
      return null;
    },
    { timeoutMs },
  );
}

/** Runs that actually executed (not reuse records), in order. */
export function executions(db: Db, episodeId: string, stage: string) {
  return db.stageRun.findMany({
    where: { episodeId, stage, reusedFromId: null },
    orderBy: { createdAt: 'asc' },
  });
}

export function reuses(db: Db, episodeId: string, stage: string) {
  return db.stageRun.findMany({
    where: { episodeId, stage, reusedFromId: { not: null } },
    orderBy: { createdAt: 'asc' },
  });
}
