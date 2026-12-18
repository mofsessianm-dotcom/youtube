/**
 * Starts a milestone 0 demo run: three dummy stages, B fails once, C runs long enough
 * to kill the worker mid-stage. Usage:
 *   pnpm demo:m0 [--sleep 15] [--cap 10] [--no-fail]
 */
import { parseArgs } from "node:util";
import { createEpisode, createPipelineQueue, loadEnv, sendControl } from "@tbbe/core";
import { createDb } from "@tbbe/db";

const { values } = parseArgs({
  options: {
    sleep: { type: "string", default: "15" },
    cap: { type: "string", default: "10" },
    estimate: { type: "string", default: "0.001" },
    "no-fail": { type: "boolean", default: false },
  },
});

const env = loadEnv();
const { db, close } = createDb(env.DATABASE_URL, { max: 1 });
const queue = createPipelineQueue(env.REDIS_URL);

try {
  const episode = await createEpisode(db, {
    workingTitle: "Milestone 0 demo",
    pipeline: "m0-demo",
    costCapUsd: Number(values.cap),
  });
  await sendControl(queue, {
    action: "start",
    episodeId: episode.id,
    input: {
      failFirstAttempt: !values["no-fail"],
      cSleepMs: Number(values.sleep) * 1000,
      cChargeEstimateUsd: Number(values.estimate),
    },
  });
  console.log(`Started demo episode ${episode.id}`);
  console.log(`Dashboard: http://127.0.0.1:${env.WEB_PORT}/episodes/${episode.id}`);
  console.log("The worker must be running with INCLUDE_TEST_STAGES=1.");
} finally {
  await queue.close();
  await close();
}
