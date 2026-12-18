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

export function waitForStatus(db: Db, episodeId: string, status: string, timeoutMs = 30_000) {
  return waitFor(
    `episode ${episodeId} to reach ${status}`,
    async () => {
      const episode = await db.episode.findUniqueOrThrow({ where: { id: episodeId } });
      return episode.status === status ? episode : null;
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
