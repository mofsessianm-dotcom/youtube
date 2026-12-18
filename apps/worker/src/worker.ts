import { StageFailure, type StageJob } from '@tbbe/core';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Orchestrator } from './orchestrator';
import { queueConnection, STAGE_QUEUE } from './queue';

/**
 * Runs stage jobs. Retryable failures are rethrown so BullMQ retries them with exponential
 * backoff (up to 3 attempts); everything else becomes UnrecoverableError and fails at once.
 * A worker that dies mid-job leaves its lock to expire; the next worker's stalled check puts
 * the job back in the queue (a crash doesn't use up a retry).
 */
export function startWorker(orchestrator: Orchestrator): Worker<StageJob> {
  const { env, engine, logger } = orchestrator;
  const worker = new Worker<StageJob>(
    STAGE_QUEUE,
    async (job: Job<StageJob>) => {
      const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      try {
        return await engine.executeJob(job.data, { finalAttempt });
      } catch (error) {
        if (error instanceof StageFailure) {
          if (error.retryable && !error.final) throw error;
          throw new UnrecoverableError(error.message);
        }
        throw error;
      }
    },
    {
      connection: queueConnection(env),
      prefix: env.QUEUE_PREFIX,
      concurrency: env.WORKER_CONCURRENCY,
      lockDuration: env.QUEUE_LOCK_DURATION_MS,
      stalledInterval: env.QUEUE_STALLED_INTERVAL_MS,
      maxStalledCount: 2,
    },
  );
  worker.on('failed', (job, error) => {
    logger.debug(
      { jobId: job?.id, stage: job?.data.stage, error: error.message },
      'job attempt failed',
    );
  });
  worker.on('error', (error) => logger.error({ error: error.message }, 'worker error'));
  return worker;
}
