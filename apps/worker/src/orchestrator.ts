import {
  createDefaultRegistry,
  type Env,
  type Logger,
  loadEngineConfig,
  loggerFromEnv,
  PipelineEngine,
  type EngineConfig,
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
  config: EngineConfig;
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
  const config = loadEngineConfig(MAX_ATTEMPTS);
  const providers =
    options.providers ??
    createProviders(env, {
      fallbackModels: config.models.fallbacks.enabled ? Object.keys(config.pricing.fallbacks) : [],
    });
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
    config,
  });
  return {
    env,
    db,
    storage,
    registry,
    providers,
    queue,
    engine,
    config,
    logger,
    async close() {
      await queue.close();
      await db.$disconnect();
    },
  };
}
