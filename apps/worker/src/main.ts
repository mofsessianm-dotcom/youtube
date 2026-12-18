import { loadEnv } from "@tbbe/core";
import { startAdminServer } from "./admin";
import { startWorker } from "./worker";

const env = loadEnv();
const running = await startWorker(env);
const admin = env.ADMIN_PORT > 0 ? startAdminServer(running.queue, env.ADMIN_PORT, running.logger) : null;

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  running.logger.info({ signal }, "shutting down");
  admin?.close();
  await running.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
