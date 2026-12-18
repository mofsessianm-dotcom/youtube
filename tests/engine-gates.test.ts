/**
 * Approval checkpoints: the engine stops at a gate, and approve / request changes / reject
 * each do the right thing. Runs the engine in-process with a test gate.
 */
import { rm } from "node:fs/promises";
import { Worker } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PipelineEngine,
  QUEUE_NAME,
  StageRegistry,
  createEpisode,
  createLogger,
  loadStudioConfig,
  redisConnection,
  sendControl,
  storageKeys,
  type GateDefinition,
  type PipelineJobData,
  type PipelineQueue,
} from "@tbbe/core";
import { approvals, episodes, eq, stageRuns, type Database } from "@tbbe/db";
import { MockEdgarProvider, MockLlmProvider, MockYouTubeProvider } from "@tbbe/providers";
import { DemoInput, testStageA, testStageC } from "@tbbe/stages";
import { LocalStorage } from "@tbbe/storage";
import { TEST_REDIS_URL, repoRoot, resetTestState, waitFor } from "./helpers";

const testTopicGate: GateDefinition<DemoInput, DemoInput> = {
  kind: "gate",
  name: "gate.topic",
  gate: "topic",
  version: 1,
  description: "Test gate",
  input: DemoInput,
  output: DemoInput,
  resolve: ({ input, payload }) => ({ ...input, completed: [...input.completed, `approved:${String(payload.pick ?? "none")}`] }),
  onChangesRequested: ({ input, notes }) => ({
    stage: "test.a",
    input: { ...input, completed: [`changes:${notes ?? ""}`] },
  }),
};

let db: Database;
let close: () => Promise<void>;
let queue: PipelineQueue;
let storageRoot: string;
let worker: Worker<PipelineJobData>;

const getEpisode = async (id: string) => (await db.select().from(episodes).where(eq(episodes.id, id)))[0]!;
const waitStatus = (id: string, status: string) =>
  waitFor(`episode ${id} to reach ${status}`, async () => {
    const e = await getEpisode(id);
    return e.status === status ? e : undefined;
  });

beforeAll(async () => {
  ({ db, close, queue, storageRoot } = await resetTestState());
  const registry = new StageRegistry().register(testStageA).register(testTopicGate).register(testStageC);
  const engine = new PipelineEngine({
    db,
    storage: new LocalStorage(storageRoot),
    queue,
    registry,
    providers: { mode: "mock", llm: new MockLlmProvider(), youtube: new MockYouTubeProvider(), edgar: new MockEdgarProvider() },
    config: loadStudioConfig(repoRoot),
    logger: createLogger("silent"),
    retry: { attempts: 2, baseDelayMs: 50 },
  });
  worker = new Worker<PipelineJobData>(QUEUE_NAME, (job) => engine.handle(job), {
    connection: redisConnection(TEST_REDIS_URL),
    concurrency: 2,
  });
});

afterAll(async () => {
  await worker?.close();
  await queue?.close();
  await close?.();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

async function startToGate(title: string) {
  const episode = await createEpisode(db, { workingTitle: title, pipeline: "m0-gate-demo" });
  await sendControl(queue, { action: "start", episodeId: episode.id, input: {} });
  await waitStatus(episode.id, "awaiting_topic_approval");
  return episode;
}

describe("approval checkpoints", () => {
  it("stops at the gate and continues after approval with the approval payload", async () => {
    const episode = await startToGate("Gate: approve");
    expect((await getEpisode(episode.id)).currentStage).toBe("gate.topic");
    expect(await new LocalStorage(storageRoot).exists(storageKeys.pendingGate(episode.id, "topic"))).toBe(true);

    await sendControl(queue, { action: "approve", episodeId: episode.id, gate: "topic", decision: "approved", payload: { pick: "candidate-3" } });
    await waitStatus(episode.id, "completed");

    const runs = await db.select().from(stageRuns).where(eq(stageRuns.episodeId, episode.id));
    expect(runs.map((r) => [r.stage, r.status]).sort()).toEqual([
      ["gate.topic", "succeeded"],
      ["test.a", "succeeded"],
      ["test.c", "succeeded"],
    ]);
    const c = runs.find((r) => r.stage === "test.c")!;
    const output = await new LocalStorage(storageRoot).getJson<{ completed: string[] }>(c.outputRef!);
    expect(output.completed).toEqual(["test.a", "approved:candidate-3", "test.c"]);
    const rows = await db.select().from(approvals).where(eq(approvals.episodeId, episode.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ gate: "topic", decision: "approved" });
  });

  it("sends the episode back when changes are requested, then stops at the gate again", async () => {
    const episode = await startToGate("Gate: changes");
    const before = await getEpisode(episode.id);
    await sendControl(queue, { action: "approve", episodeId: episode.id, gate: "topic", decision: "changes_requested", notes: "sharper angle" });
    await waitFor("a second test.a run", async () => {
      const runs = await db.select().from(stageRuns).where(eq(stageRuns.episodeId, episode.id));
      return runs.filter((r) => r.stage === "test.a" && r.status === "succeeded").length === 2;
    });
    const again = await waitStatus(episode.id, "awaiting_topic_approval");
    expect(again.runToken).toBe(before.runToken + 1);
    const pending = await new LocalStorage(storageRoot).getJson<{ completed: string[] }>(storageKeys.pendingGate(episode.id, "topic"));
    expect(pending.completed).toEqual(["changes:sharper angle", "test.a"]);
  });

  it("cancels the episode when rejected", async () => {
    const episode = await startToGate("Gate: reject");
    await sendControl(queue, { action: "approve", episodeId: episode.id, gate: "topic", decision: "rejected", notes: "not our kind of story" });
    const canceled = await waitStatus(episode.id, "canceled");
    expect(canceled.lastError).toMatch(/not our kind of story/);
  });

  it("ignores an approval for a gate the episode is not waiting at", async () => {
    const episode = await startToGate("Gate: wrong gate");
    await sendControl(queue, { action: "approve", episodeId: episode.id, gate: "script", decision: "approved" });
    await new Promise((r) => setTimeout(r, 1000));
    const e = await getEpisode(episode.id);
    expect(e.status).toBe("awaiting_topic_approval");
    const rows = await db.select().from(approvals).where(eq(approvals.episodeId, episode.id));
    expect(rows).toHaveLength(0);
  });

  it("resume at a gate keeps waiting instead of skipping it", async () => {
    const episode = await startToGate("Gate: resume");
    await sendControl(queue, { action: "resume", episodeId: episode.id });
    await waitFor("resume to be processed", async () => (await getEpisode(episode.id)).runToken === 1);
    await new Promise((r) => setTimeout(r, 500));
    const e = await getEpisode(episode.id);
    expect(e.status).toBe("awaiting_topic_approval");
    expect(e.currentStage).toBe("gate.topic");
  });
});
