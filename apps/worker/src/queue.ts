import type { Env, StageJob, StageQueue } from '@tbbe/core';
import { type ConnectionOptions, Queue } from 'bullmq';

export const STAGE_QUEUE = 'stages';

/** Live job states: a job in one of these will still run, so it is left alone. */
const LIVE_STATES = new Set(['waiting', 'delayed', 'active', 'prioritized', 'waiting-children']);

export function queueConnection(env: Pick<Env, 'REDIS_URL'>): ConnectionOptions {
  // BullMQ's blocking connections need maxRetriesPerRequest: null.
  return { url: env.REDIS_URL, maxRetriesPerRequest: null };
}

export function createStageQueueClient(
  env: Pick<Env, 'REDIS_URL' | 'QUEUE_PREFIX'>,
): Queue<StageJob> {
  return new Queue<StageJob>(STAGE_QUEUE, {
    connection: queueConnection(env),
    prefix: env.QUEUE_PREFIX,
  });
}

/**
 * The engine's StageQueue on BullMQ. The job id is the idempotency key, so one input never has
 * two live jobs: a stalled job from a dead worker and the reconciler's re-queue are the same job.
 */
export class BullStageQueue implements StageQueue {
  constructor(
    readonly queue: Queue<StageJob>,
    private readonly options: { attempts: number; backoffMs: number },
  ) {}

  async ensureJob(job: StageJob): Promise<boolean> {
    const existing = await this.queue.getJob(job.idempotencyKey);
    if (existing) {
      const state = await existing.getState();
      if (LIVE_STATES.has(state)) return false;
      // Completed (e.g. paused on budget, now resumed) or failed (now retried by hand): replace.
      await existing.remove();
    }
    await this.queue.add(job.stage, job, {
      jobId: job.idempotencyKey,
      attempts: this.options.attempts,
      backoff: { type: 'exponential', delay: this.options.backoffMs },
      removeOnComplete: { age: 7 * 24 * 3600, count: 1000 },
      removeOnFail: { age: 30 * 24 * 3600 },
    });
    return true;
  }
}
