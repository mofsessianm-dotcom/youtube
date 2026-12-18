import "server-only";
import { createPipelineQueue, loadEnv, type Env, type PipelineQueue } from "@tbbe/core";
import { createDb, type Database } from "@tbbe/db";
import { LocalStorage } from "@tbbe/storage";

interface Services {
  env: Env;
  db: Database;
  queue: PipelineQueue;
  storage: LocalStorage;
}

const globalForServices = globalThis as unknown as { __tbbeServices?: Services };

/** One database pool and queue connection per server process (survives dev hot reloads). */
export function services(): Services {
  if (!globalForServices.__tbbeServices) {
    const env = loadEnv();
    globalForServices.__tbbeServices = {
      env,
      db: createDb(env.DATABASE_URL, { max: 5 }).db,
      queue: createPipelineQueue(env.REDIS_URL),
      storage: new LocalStorage(env.storageRoot),
    };
  }
  return globalForServices.__tbbeServices;
}
