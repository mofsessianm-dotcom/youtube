/**
 * The worker process: runs stage jobs, re-drives episodes that were mid-stage when the last
 * worker stopped, and shuts down gracefully (first Ctrl+C finishes the current stage, a second
 * exits at once).
 */
import { loadEnv, loggerFromEnv } from '@tbbe/core';
import { createOrchestrator } from './orchestrator';
import { removePidFile, workerPidFile, writePidFile } from './pid';
import { startWorker } from './worker';

const env = loadEnv();
const logger = loggerFromEnv(env, 'worker');
if (env.PROVIDERS === 'live') {
  logger.warn('PROVIDERS=live: live adapters arrive in milestone 1, so paid stages will fail fast');
}
const orchestrator = createOrchestrator(env, { logger });
const pidFile = workerPidFile(env.DATA_DIR);
writePidFile(pidFile);

const worker = startWorker(orchestrator);
await worker.waitUntilReady();
logger.info(
  { pid: process.pid, concurrency: env.WORKER_CONCURRENCY, providers: env.PROVIDERS },
  'worker started',
);

const reconciled = await orchestrator.engine.reconcile();
if (reconciled.length > 0) {
  logger.info({ episodes: reconciled }, 'resumed episodes that were mid-stage');
}

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) {
    logger.warn({ signal }, 'second signal: exiting now');
    process.exit(130);
  }
  stopping = true;
  logger.info({ signal }, 'shutting down: finishing the current stage (Ctrl+C again to exit now)');
  try {
    await worker.close();
    await orchestrator.close();
  } finally {
    removePidFile(pidFile);
    logger.info('worker stopped');
    process.exit(0);
  }
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
