/**
 * Milestone 0 gate (docs/BUILD_BRIEF.md):
 *  1. A test episode runs three dummy stages, A -> B -> C.
 *  2. B throws a retryable error on its first attempt, then succeeds on retry.
 *  3. The worker is killed while C runs; on restart only C re-runs, A and B are reused.
 *  4. A pretend paid call records a cost entry; an episode with a $0.01 cap pauses with paused_budget.
 * Plus: re-running a finished episode reuses every stage from its idempotency key.
 *
 * Needs Postgres and Redis (docker compose up -d). Run with: pnpm test:gate:m0
 */
import { rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEpisode, sendControl, storageKeys, type PipelineQueue } from "@tbbe/core";
import { costEntries, episodes, eq, stageRuns, type Database, type Episode } from "@tbbe/db";
import { LocalStorage } from "@tbbe/storage";
import { resetTestState, spawnWorker, waitFor, workerEnv, type SpawnedWorker } from "./helpers";

let db: Database;
let close: () => Promise<void>;
let queue: PipelineQueue;
let storageRoot: string;
const workers: SpawnedWorker[] = [];

const getEpisode = async (id: string) => (await db.select().from(episodes).where(eq(episodes.id, id)))[0]!;
const runsFor = async (id: string) => db.select().from(stageRuns).where(eq(stageRuns.episodeId, id));
const runFor = async (id: string, stage: string) => (await runsFor(id)).find((r) => r.stage === stage);
const queueIdle = async () => {
  const counts = await queue.getJobCounts("active", "waiting", "delayed", "prioritized");
  return Object.values(counts).every((n) => n === 0);
};

function startWorker() {
  const worker = spawnWorker(workerEnv(storageRoot));
  workers.push(worker);
  return worker;
}

beforeAll(async () => {
  ({ db, close, queue, storageRoot } = await resetTestState());
});

afterAll(async () => {
  for (const w of workers) if (w.child.exitCode === null) w.child.kill("SIGTERM");
  await Promise.all(workers.map((w) => Promise.race([w.exited, new Promise((r) => setTimeout(r, 5000))])));
  await queue?.close();
  await close?.();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

describe("milestone 0 gate", () => {
  let episode: Episode;

  it("retries B, survives a worker killed mid-C, and reuses A and B", async () => {
    episode = await createEpisode(db, { workingTitle: "M0 gate: crash and resume", pipeline: "m0-demo", costCapUsd: 10 });
    const first = startWorker();
    await sendControl(queue, {
      action: "start",
      episodeId: episode.id,
      input: { failFirstAttempt: true, cSleepMs: 6000, cChargeEstimateUsd: 0.001, cChargeUsd: 0.001 },
    });

    // C starts only after A succeeded and B failed once, then succeeded.
    await waitFor("test.c to start running", async () => (await runFor(episode.id, "test.c"))?.status === "running", {
      timeoutMs: 60_000,
    }).catch((err) => {
      throw new Error(`${err.message}\nWorker output:\n${first.output()}`);
    });
    expect((await runFor(episode.id, "test.b"))?.attempt).toBe(2);

    // Simulate a crash: no graceful shutdown, the job's lock is simply abandoned.
    first.child.kill("SIGKILL");
    await first.exited;
    expect((await runFor(episode.id, "test.c"))?.status).toBe("running");

    const second = startWorker();
    const done = await waitFor(
      "the episode to complete after restart",
      async () => {
        const e = await getEpisode(episode.id);
        if (e.status === "failed") throw new Error(`Episode failed: ${e.lastError}\n${second.output()}`);
        return e.status === "completed" ? e : undefined;
      },
      { timeoutMs: 90_000 },
    ).catch((err) => {
      throw new Error(`${err.message}\nWorker output:\n${second.output()}`);
    });
    expect(done.currentStage).toBeNull();

    const runs = await runsFor(episode.id);
    const byStage = Object.fromEntries(runs.map((r) => [r.stage, r]));
    expect(runs).toHaveLength(3);
    expect(byStage["test.a"]).toMatchObject({ status: "succeeded", attempt: 1 });
    expect(byStage["test.b"]).toMatchObject({ status: "succeeded", attempt: 2 });
    // C executed twice: once in the killed worker, once after restart.
    expect(byStage["test.c"]).toMatchObject({ status: "succeeded", attempt: 2 });

    const storage = new LocalStorage(storageRoot);
    const output = await storage.getJson<{ completed: string[] }>(byStage["test.c"]!.outputRef!);
    expect(output.completed).toEqual(["test.a", "test.b", "test.c"]);
    expect(await storage.exists(storageKeys.initialInput(episode.id))).toBe(true);
  });

  it("records the pretend paid call in the cost ledger", async () => {
    const costs = await db.select().from(costEntries).where(eq(costEntries.episodeId, episode.id));
    expect(costs).toHaveLength(1);
    expect(costs[0]).toMatchObject({ provider: "mock", unit: "call", quantity: 1, usd: 0.001 });
    expect(costs[0]!.stageRunId).toBe((await runFor(episode.id, "test.c"))!.id);
  });

  it("re-running a finished episode reuses every stage instead of executing it again", async () => {
    const before = await getEpisode(episode.id);
    await sendControl(queue, { action: "rerun", episodeId: episode.id });
    await waitFor(
      "the re-run to finish",
      async () => {
        const e = await getEpisode(episode.id);
        return e.runToken === before.runToken + 1 && e.status === "completed" && (await queueIdle());
      },
      { timeoutMs: 30_000 },
    );
    const runs = await runsFor(episode.id);
    expect(runs).toHaveLength(3);
    expect(Object.fromEntries(runs.map((r) => [r.stage, r.attempt]))).toEqual({ "test.a": 1, "test.b": 2, "test.c": 2 });
    const costs = await db.select().from(costEntries).where(eq(costEntries.episodeId, episode.id));
    expect(costs).toHaveLength(1);
  });

  it("pauses an episode whose spend would pass its cap", async () => {
    const capped = await createEpisode(db, { workingTitle: "M0 gate: budget cap", pipeline: "m0-demo", costCapUsd: 0.01 });
    await sendControl(queue, {
      action: "start",
      episodeId: capped.id,
      input: { failFirstAttempt: false, cSleepMs: 0, cChargeEstimateUsd: 0.02, cChargeUsd: 0.02 },
    });
    const paused = await waitFor(
      "the capped episode to pause",
      async () => {
        const e = await getEpisode(capped.id);
        return e.status === "paused_budget" ? e : undefined;
      },
      { timeoutMs: 30_000 },
    );
    expect(paused.lastError).toMatch(/spend cap/);
    expect(paused.currentStage).toBe("test.c");
    expect((await runFor(capped.id, "test.c"))?.status).toBe("paused_budget");
    const costs = await db.select().from(costEntries).where(eq(costEntries.episodeId, capped.id));
    expect(costs).toHaveLength(0);
  });

  it("marks an episode failed when its pipeline needs stages that aren't built", async () => {
    const doc = await createEpisode(db, { workingTitle: "Not built yet", pipeline: "documentary" });
    await sendControl(queue, { action: "start", episodeId: doc.id, input: {} });
    const failed = await waitFor("the start to fail cleanly", async () => {
      const e = await getEpisode(doc.id);
      return e.status === "failed" ? e : undefined;
    });
    expect(failed.lastError).toMatch(/not built yet/);
  });
});
