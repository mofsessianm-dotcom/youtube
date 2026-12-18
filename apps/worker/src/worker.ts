import { Worker } from "bullmq";
import {
  PipelineEngine,
  QUEUE_NAME,
  createLogger,
  createPipelineQueue,
  loadStudioConfig,
  redisConnection,
  type Env,
  type Logger,
  type PipelineJobData,
} from "@tbbe/core";
import { createDb } from "@tbbe/db";
import { runMigrations } from "@tbbe/db/migrate";
import { createProviders } from "@tbbe/providers";
import { createRegistry } from "@tbbe/stages";
import { LocalStorage } from "@tbbe/storage";

export interface StartWorkerOptions {
  includeTestStages?: boolean;
  logger?: Logger;
}

/** Wires the engine to a BullMQ worker. Migrations run on start-up. */
export async function startWorker(env: Env, options: StartWorkerOptions = {}) {
  const logger = options.logger ?? createLogger(env.LOG_LEVEL, "worker");
  const config = loadStudioConfig(env.repoRoot);
  const { db, close: closeDb } = createDb(env.DATABASE_URL);
  await runMigrations(db);

  const storage = new LocalStorage(env.storageRoot);
  const providers = createProviders(env, config);
  const registry = createRegistry({ includeTestStages: options.includeTestStages ?? env.INCLUDE_TEST_STAGES === "1" });
  const queue = createPipelineQueue(env.REDIS_URL);
  const engine = new PipelineEngine({
    db,
    storage,
    queue,
    registry,
    providers,
    config,
    logger,
    retry: env.RETRY_BASE_DELAY_MS !== undefined ? { baseDelayMs: env.RETRY_BASE_DELAY_MS } : undefined,
  });

  const worker = new Worker<PipelineJobData>(QUEUE_NAME, (job) => engine.handle(job), {
    connection: redisConnection(env.REDIS_URL),
    concurrency: env.WORKER_CONCURRENCY,
    lockDuration: env.WORKER_LOCK_DURATION_MS,
    stalledInterval: env.WORKER_STALLED_INTERVAL_MS,
    maxStalledCount: 2,
  });
  worker.on("failed", (job, err) => logger.warn({ jobId: job?.id, job: job?.name, err: err.message }, "job failed"));
  worker.on("stalled", (jobId) => logger.warn({ jobId }, "job stalled (worker died?); it will run again"));
  worker.on("error", (err) => logger.error({ err: err.message }, "worker error"));

  logger.info(
    { mode: providers.mode, stages: registry.list().map((s) => s.name), concurrency: env.WORKER_CONCURRENCY },
    "worker started",
  );

  const close = async () => {
    engine.abortAll();
    await worker.close();
    await queue.close();
    await closeDb();
  };

  return { worker, queue, engine, db, storage, registry, providers, logger, close };
}
