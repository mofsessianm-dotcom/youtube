import { loadEnv, loggerFromEnv } from '@tbbe/core';
import { createOrchestrator, type Orchestrator } from '@tbbe/worker';

/**
 * Process-wide orchestrator (Postgres, storage, registry, engine, queue), cached on globalThis
 * so dev hot reloads don't leak connections. The dashboard reads through it and its actions
 * call the engine; the worker process runs the stages.
 */
const cache = globalThis as unknown as { __tbbe?: Orchestrator };

export function services(): Orchestrator {
  if (!cache.__tbbe) {
    const env = loadEnv();
    cache.__tbbe = createOrchestrator(env, { logger: loggerFromEnv(env, 'web') });
  }
  return cache.__tbbe;
}
