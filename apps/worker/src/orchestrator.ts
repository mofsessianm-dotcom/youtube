import {
  createDefaultRegistry,
  type Env,
  type Logger,
  loadBrandKit,
  loadPricing,
  loggerFromEnv,
  PipelineEngine,
  type Providers,
  resolveFromRoot,
  type StageJob,
  type StageRegistry,
} from '@tbbe/core';
import { createDb, type Db } from '@tbbe/db';
import { createProviders } from '@tbbe/providers';
import { LocalStorage } from '@tbbe/storage';
import type { Queue } from 'bullmq';
import { BullStageQueue, createStageQueueClient } from './queue';

/** The brief: at most 3 attempts, retryable errors only. */
export const MAX_ATTEMPTS = 3;

export interface Orchestrator {
  env: Env;
  db: Db;
  storage: LocalStorage;
  registry: StageRegistry;
  providers: Providers;
  queue: Queue<StageJob>;
  engine: PipelineEngine;
  logger: Logger;
  close(): Promise<void>;
}

/**
 * Wires the engine to Postgres, local storage, providers and the BullMQ queue. The worker,
 * the demo scripts and the tests all start here.
 */
export function createOrchestrator(
  env: Env,
  options: { logger?: Logger; registry?: StageRegistry; providers?: Providers } = {},
): Orchestrator {
  const logger = options.logger ?? loggerFromEnv(env);
  const db = createDb(env.DATABASE_URL);
  const storage = new LocalStorage(resolveFromRoot(env.DATA_DIR));
  const registry = options.registry ?? createDefaultRegistry();
  const providers = options.providers ?? createProviders(env);
  const queue = createStageQueueClient(env);
  const engine = new PipelineEngine({
    db,
    storage,
    registry,
    providers,
    queue: new BullStageQueue(queue, {
      attempts: MAX_ATTEMPTS,
      backoffMs: env.RETRY_BASE_DELAY_MS,
    }),
    logger,
    config: { pricing: loadPricing(), brandKit: loadBrandKit(), maxAttempts: MAX_ATTEMPTS },
  });
  return {
    env,
    db,
    storage,
    registry,
    providers,
    queue,
    engine,
    logger,
    async close() {
      await queue.close();
      await db.$disconnect();
    },
  };
}
