import {
  type ApprovalGate,
  type Db,
  type Episode,
  EpisodeStatus,
  type Prisma,
  type StageRun,
} from '@tbbe/db';
import { type Storage, getJson, putJson, storageKeys } from '@tbbe/storage';
import { z } from 'zod';
import { budgetedLlm, meteredYouTube } from '../budget/budgeted';
import { BudgetGuard } from '../budget/guard';
import { BudgetExceededError, describeError, isRetryable } from '../errors';
import type { Logger } from '../logger';
import type { Providers } from '../providers/types';
import { type StageName, gateKey } from '../stages/names';
import type { StageRegistry } from '../stages/registry';
import { TERMINAL_STATUSES, awaitingStatus, failedStatus, runningStatus } from '../stages/status';
import type { AnyStage, EngineConfig, EpisodeInfo } from '../stages/types';
import { runJsonTool } from './exec';
import { computeIdempotencyKey, computeInputHash } from './keys';

/** What a queue job carries. The key pins the job to one exact input. */
export interface StageJob {
  episodeId: string;
  stage: string;
  idempotencyKey: string;
}

/** The engine's view of the job queue (BullMQ in apps/worker, a fake in tests). */
export interface StageQueue {
  /** Makes sure one live job exists for this key; returns true if it added one. */
  ensureJob(job: StageJob): Promise<boolean>;
}

export interface EngineDeps {
  db: Db;
  storage: Storage;
  registry: StageRegistry;
  providers: Providers;
  queue: StageQueue;
  logger: Logger;
  config: EngineConfig;
}

export type AdvanceResult =
  | { state: 'enqueued'; stage: string }
  | { state: 'awaiting_approval'; stage: string }
  | { state: 'complete' }
  | { state: 'failed'; stage: string }
  | { state: 'halted'; status: string };

export type JobOutcome = 'succeeded' | 'already_succeeded' | 'paused_budget' | 'skipped' | 'stale';

/** Thrown by executeJob when a stage fails. The worker turns it into a retry or a final failure. */
export class StageFailure extends Error {
  override name = 'StageFailure';
  constructor(
    readonly original: unknown,
    readonly retryable: boolean,
    readonly final: boolean,
  ) {
    super(describeError(original), { cause: original });
  }
}

export const INTERRUPTED_MESSAGE =
  'Interrupted: the worker stopped while this attempt was running (crash or kill). Re-running it.';

const HALTED: readonly string[] = [...TERMINAL_STATUSES, 'paused_budget'];

function toStatus(value: string): EpisodeStatus {
  if (!(value in EpisodeStatus)) {
    throw new Error(`"${value}" is not an EpisodeStatus: run \`pnpm db:gen-status\` and migrate`);
  }
  return value as EpisodeStatus;
}

function episodeInfo(episode: Episode): EpisodeInfo {
  return {
    id: episode.id,
    slug: episode.slug,
    workingTitle: episode.workingTitle,
    company: episode.company,
    pipeline: episode.pipeline,
    params: episode.params,
    targetMinutes: episode.targetMinutes,
  };
}

/**
 * The pipeline engine.
 *
 * `advance` walks an episode's pipeline from the first stage. For each stage it resolves the
 * input and computes the idempotency key; a stage with a succeeded run for that key is reused
 * (its stored output feeds the next stage), a gate without a decision stops the walk, and the
 * first stage that still has to run gets exactly one queued run and one queue job. Because the
 * walk is driven only by keys, the same call starts an episode, continues it after each stage,
 * resumes it after a crash or a budget pause, and re-runs only what changed after an edit.
 */
export class PipelineEngine {
  readonly guard: BudgetGuard;

  constructor(private readonly deps: EngineDeps) {
    this.guard = new BudgetGuard(deps.db);
  }

  get registry(): StageRegistry {
    return this.deps.registry;
  }

  async createEpisode(params: {
    slug: string;
    workingTitle: string;
    company?: string | null;
    pipeline?: string;
    params?: Prisma.InputJsonValue;
    costCapUsd?: number;
    targetMinutes?: number;
  }): Promise<Episode> {
    const pipeline = params.pipeline ?? 'main';
    this.deps.registry.pipeline(pipeline);
    return this.deps.db.episode.create({
      data: {
        slug: params.slug,
        workingTitle: params.workingTitle,
        company: params.company ?? null,
        pipeline,
        params: params.params ?? {},
        ...(params.costCapUsd !== undefined ? { costCapUsd: params.costCapUsd } : {}),
        ...(params.targetMinutes !== undefined ? { targetMinutes: params.targetMinutes } : {}),
      },
    });
  }

  /** Starts (or restarts) an episode from the top; finished stages are reused by key. */
  startEpisode(episodeId: string): Promise<AdvanceResult> {
    return this.advance(episodeId, { recordReuseFrom: 0 });
  }

  /**
   * Continues an episode that is paused on budget or failed: re-walks from the top (reusing
   * every finished stage) and queues the stage that stopped. Raise the cap first for a
   * budget pause.
   */
  resume(episodeId: string): Promise<AdvanceResult> {
    return this.advance(episodeId, { recordReuseFrom: 0, force: true });
  }

  async setCostCap(episodeId: string, costCapUsd: number): Promise<void> {
    await this.deps.db.episode.update({ where: { id: episodeId }, data: { costCapUsd } });
  }

  /**
   * Run on worker start: re-drives every episode that was mid-stage. Finished stages come back
   * from their keys; the interrupted stage's job is confirmed (BullMQ also re-queues a stalled
   * job once its lock expires; the job id is the key, so the two never duplicate).
   */
  async reconcile(): Promise<{ episodeId: string; result: AdvanceResult }[]> {
    const running = this.deps.registry
      .list()
      .filter((s) => !s.isGate)
      .map((s) => toStatus(runningStatus(s.name)));
    const episodes = await this.deps.db.episode.findMany({
      where: { status: { in: running } },
      select: { id: true },
    });
    const results = [];
    for (const { id } of episodes) {
      results.push({ episodeId: id, result: await this.advance(id, { recordReuseFrom: 0 }) });
    }
    return results;
  }

  async advance(
    episodeId: string,
    options: { recordReuseFrom?: number; force?: boolean } = {},
  ): Promise<AdvanceResult> {
    const { db, registry, storage, logger, config } = this.deps;
    const recordReuseFrom = options.recordReuseFrom ?? Number.POSITIVE_INFINITY;
    return db.$transaction(
      async (tx) => {
        // One walk per episode at a time: concurrent walks (a stage finishing while the
        // reconciler runs) would otherwise both queue the next stage.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${episodeId}, 0))`;
        const episode = await tx.episode.findUniqueOrThrow({ where: { id: episodeId } });
        const failed = episode.status.endsWith('_failed');
        if (!options.force && (HALTED.includes(episode.status) || failed)) {
          return { state: 'halted', status: episode.status };
        }
        if (options.force && (TERMINAL_STATUSES as readonly string[]).includes(episode.status)) {
          return { state: 'halted', status: episode.status };
        }
        const info = episodeInfo(episode);
        const pipeline = registry.pipeline(episode.pipeline);
        const outputs = new Map<string, unknown>();
        let previous: string | null = null;
        const log = logger.child({ episodeId });

        for (const [index, name] of pipeline.stages.entries()) {
          const stage = registry.get(name);
          const raw: unknown = await stage.resolveInput({
            episode: info,
            outputs,
            previousStage: previous,
            db,
            storage,
            config,
          });
          const parsed = stage.inputSchema.safeParse(raw);
          if (!parsed.success) {
            await tx.stageRun.create({
              data: {
                episodeId,
                stage: name,
                stageVersion: stage.version,
                idempotencyKey: 'invalid-input',
                inputHash: 'invalid-input',
                status: 'failed',
                attempt: 1,
                error: `Input for ${name} is invalid. ${describeError(parsed.error)}`,
                startedAt: new Date(),
                finishedAt: new Date(),
              },
            });
            await setStatus(tx, episodeId, failedStatus(name));
            log.error({ stage: name }, 'stage input failed validation');
            return { state: 'failed', stage: name };
          }
          const input = parsed.data;
          const inputHash = computeInputHash(input);
          const key = computeIdempotencyKey({
            episodeId,
            stage: name,
            stageVersion: stage.version,
            inputHash,
          });

          const done = await tx.stageRun.findFirst({
            where: { idempotencyKey: key, status: 'succeeded', reusedFromId: null },
            orderBy: { createdAt: 'desc' },
          });
          if (done) {
            outputs.set(name, await this.loadOutput(stage, done));
            if (index >= recordReuseFrom) {
              const now = new Date();
              await tx.stageRun.create({
                data: {
                  episodeId,
                  stage: name,
                  stageVersion: stage.version,
                  idempotencyKey: key,
                  inputHash,
                  status: 'succeeded',
                  attempt: 0,
                  inputRef: done.inputRef,
                  outputRef: done.outputRef,
                  reusedFromId: done.id,
                  startedAt: now,
                  finishedAt: now,
                },
              });
              log.info({ stage: name, reusedFromId: done.id }, 'reused succeeded run (same key)');
            }
            previous = name;
            continue;
          }

          if (stage.isGate) {
            const waiting = await tx.stageRun.findFirst({
              where: { idempotencyKey: key, status: 'awaiting_approval' },
            });
            if (!waiting) {
              await this.createRunWithInput(tx, {
                episodeId,
                stage,
                key,
                inputHash,
                input,
                status: 'awaiting_approval',
                attempt: 1,
              });
            }
            await setStatus(tx, episodeId, awaitingStatus(name));
            log.info({ stage: name }, 'stopped at gate, awaiting approval');
            return { state: 'awaiting_approval', stage: name };
          }

          const active = await tx.stageRun.findFirst({
            where: { idempotencyKey: key, status: { in: ['queued', 'running'] } },
          });
          if (!active) {
            const attempt = (await countExecutions(tx, key)) + 1;
            await this.createRunWithInput(tx, {
              episodeId,
              stage,
              key,
              inputHash,
              input,
              status: 'queued',
              attempt,
            });
          }
          await setStatus(tx, episodeId, runningStatus(name));
          const added = await this.deps.queue.ensureJob({
            episodeId,
            stage: name,
            idempotencyKey: key,
          });
          log.info({ stage: name, added }, added ? 'queued stage' : 'stage already queued');
          return { state: 'enqueued', stage: name };
        }

        await setStatus(tx, episodeId, pipeline.completeStatus);
        log.info({ status: pipeline.completeStatus }, 'pipeline complete');
        return { state: 'complete' };
      },
      { timeout: 30_000, maxWait: 15_000 },
    );
  }

  /**
   * Runs one stage job. Returns an outcome, or throws StageFailure (the worker retries
   * retryable failures with backoff, up to the attempt limit, and fails the rest at once).
   */
  async executeJob(
    job: StageJob,
    meta: { finalAttempt: boolean; signal?: AbortSignal },
  ): Promise<JobOutcome> {
    const { db, registry, storage, logger, config } = this.deps;
    const log = logger.child({ episodeId: job.episodeId, stage: job.stage });
    const episode = await db.episode.findUnique({ where: { id: job.episodeId } });
    if (!episode) return 'skipped';
    if (HALTED.includes(episode.status)) {
      log.info({ status: episode.status }, 'episode is halted; skipping job');
      return 'skipped';
    }
    const stage = registry.get(job.stage);
    const pipeline = registry.pipeline(episode.pipeline);
    const index = pipeline.stages.indexOf(job.stage as StageName);

    const succeeded = await db.stageRun.findFirst({
      where: { idempotencyKey: job.idempotencyKey, status: 'succeeded', reusedFromId: null },
    });
    if (succeeded) {
      await this.advance(job.episodeId, { recordReuseFrom: index + 1 });
      return 'already_succeeded';
    }
    const latest = await db.stageRun.findFirst({
      where: { idempotencyKey: job.idempotencyKey, reusedFromId: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!latest?.inputRef) {
      log.warn('no stored input for this job (superseded); skipping');
      return 'stale';
    }

    // Attempts left `running` by a worker that died: record them as interrupted.
    const orphans = await db.stageRun.findMany({
      where: { idempotencyKey: job.idempotencyKey, status: 'running' },
    });
    for (const orphan of orphans) {
      await db.stageRun.update({
        where: { id: orphan.id },
        data: { status: 'failed', error: INTERRUPTED_MESSAGE, finishedAt: new Date() },
      });
      await this.guard.releaseForRun(orphan.id);
      log.warn({ runId: orphan.id, attempt: orphan.attempt }, 'found interrupted attempt');
    }

    const queued = await db.stageRun.findFirst({
      where: { idempotencyKey: job.idempotencyKey, status: 'queued' },
      orderBy: { createdAt: 'desc' },
    });
    const run = queued
      ? await db.stageRun.update({
          where: { id: queued.id },
          data: { status: 'running', startedAt: new Date() },
        })
      : await db.stageRun.create({
          data: {
            episodeId: job.episodeId,
            stage: job.stage,
            stageVersion: stage.version,
            idempotencyKey: job.idempotencyKey,
            inputHash: latest.inputHash,
            status: 'running',
            attempt: (await countExecutions(db, job.idempotencyKey)) + 1,
            inputRef: latest.inputRef,
            startedAt: new Date(),
          },
        });
    await setStatus(db, job.episodeId, runningStatus(job.stage));
    const runLog = log.child({ runId: run.id, attempt: run.attempt });
    runLog.info('stage started');

    try {
      const input = stage.inputSchema.parse(await getJson(storage, latest.inputRef, z.unknown()));
      const scope = {
        guard: this.guard,
        pricing: config.pricing,
        episodeId: job.episodeId,
        stageRunId: run.id,
        logger: runLog,
      };
      const output = stage.outputSchema.parse(
        await stage.run({
          episode: episodeInfo(episode),
          episodeId: job.episodeId,
          runId: run.id,
          stage: stage.name,
          attempt: run.attempt,
          input,
          logger: runLog,
          storage,
          db,
          providers: {
            llm: budgetedLlm(this.deps.providers.llm, scope),
            youtube: meteredYouTube(this.deps.providers.youtube, scope),
            edgar: this.deps.providers.edgar,
          },
          config,
          exec: runJsonTool,
          signal: meta.signal ?? new AbortController().signal,
          fileKey: (name) => storageKeys.stageRunFile(job.episodeId, job.stage, run.id, name),
        }),
      );
      const outputRef = storageKeys.stageRunFile(job.episodeId, job.stage, run.id, 'output.json');
      await putJson(storage, outputRef, output);
      await db.stageRun.update({
        where: { id: run.id },
        data: { status: 'succeeded', outputRef, finishedAt: new Date() },
      });
      runLog.info('stage succeeded');
    } catch (error) {
      return this.handleFailure(run, error, meta.finalAttempt, runLog);
    }
    await this.advance(job.episodeId, { recordReuseFrom: index + 1 });
    return 'succeeded';
  }

  private async handleFailure(
    run: StageRun,
    error: unknown,
    finalAttempt: boolean,
    log: Logger,
  ): Promise<JobOutcome> {
    const { db } = this.deps;
    await this.guard.releaseForRun(run.id);
    if (error instanceof BudgetExceededError) {
      await db.stageRun.update({
        where: { id: run.id },
        data: { status: 'paused_budget', error: describeError(error), finishedAt: new Date() },
      });
      await setStatus(db, run.episodeId, 'paused_budget');
      log.warn({ details: error.details }, 'paused: budget cap reached');
      return 'paused_budget';
    }
    const retryable = isRetryable(error);
    const final = !retryable || finalAttempt;
    const message = describeError(error);
    await db.stageRun.update({
      where: { id: run.id },
      data: {
        status: 'failed',
        error: final ? message : `${message} (retryable: will retry with backoff)`,
        finishedAt: new Date(),
      },
    });
    if (final) await setStatus(db, run.episodeId, failedStatus(run.stage));
    log[final ? 'error' : 'warn']({ retryable, final, error: message }, 'stage failed');
    throw new StageFailure(error, retryable, final);
  }

  /**
   * Records a human decision at a gate.
   * - approved: the gate's output is `decide(input, payload)` (default: its input), its
   *   `onDecision` hook runs, and the walk continues past the gate.
   * - changes_requested: the notes are recorded and the episode re-walks. Stages whose input
   *   includes requested changes (script.revise) get a new key and run again; the episode stops
   *   at the gate once more.
   * - rejected: the episode ends as rejected.
   */
  async decideGate(params: {
    episodeId: string;
    gate: string;
    decision: 'approved' | 'rejected' | 'changes_requested';
    notes?: string;
    payload?: unknown;
  }): Promise<AdvanceResult | null> {
    const { db, storage, registry } = this.deps;
    const stage = registry.get(params.gate);
    if (!stage.isGate) throw new Error(`${params.gate} is not a gate`);
    const run = await db.stageRun.findFirst({
      where: { episodeId: params.episodeId, stage: params.gate, status: 'awaiting_approval' },
      orderBy: { createdAt: 'desc' },
    });
    if (!run?.inputRef) throw new Error(`${params.gate} is not awaiting approval`);
    const gate = gateKey(params.gate) as ApprovalGate;
    const now = new Date();
    const input = stage.inputSchema.parse(await getJson(storage, run.inputRef, z.unknown()));
    const approval = (decision: 'approved' | 'rejected' | 'changes_requested') =>
      db.approval.create({
        data: {
          episodeId: params.episodeId,
          gate,
          decision,
          notes: params.notes ?? null,
          stageRunId: run.id,
        },
      });

    if (params.decision !== 'approved') {
      if (params.decision === 'changes_requested' && !params.notes?.trim()) {
        throw new Error('Requesting changes needs notes saying what to change');
      }
      await db.$transaction([
        db.stageRun.update({
          where: { id: run.id },
          data: { status: 'canceled', finishedAt: now },
        }),
        approval(params.decision),
        ...(params.decision === 'rejected'
          ? [db.episode.update({ where: { id: params.episodeId }, data: { status: 'rejected' } })]
          : []),
      ]);
      await stage.onDecision?.({
        db,
        episodeId: params.episodeId,
        decision: params.decision,
        input,
        output: null,
        notes: params.notes ?? null,
      });
      return params.decision === 'rejected' ? null : this.advance(params.episodeId);
    }

    const output = stage.outputSchema.parse(
      stage.decide ? stage.decide(input, params.payload) : input,
    );
    const outputRef = storageKeys.stageRunFile(
      params.episodeId,
      params.gate,
      run.id,
      'output.json',
    );
    await putJson(storage, outputRef, output);
    await db.$transaction([
      db.stageRun.update({
        where: { id: run.id },
        data: { status: 'succeeded', outputRef, finishedAt: now },
      }),
      approval('approved'),
    ]);
    await stage.onDecision?.({
      db,
      episodeId: params.episodeId,
      decision: 'approved',
      input,
      output,
      notes: params.notes ?? null,
    });
    const episode = await db.episode.findUniqueOrThrow({ where: { id: params.episodeId } });
    const index = registry.pipeline(episode.pipeline).stages.indexOf(params.gate as StageName);
    return this.advance(params.episodeId, { recordReuseFrom: index + 1, force: true });
  }

  private async loadOutput(stage: AnyStage, run: StageRun): Promise<unknown> {
    if (!run.outputRef) throw new Error(`Succeeded run ${run.id} of ${stage.name} has no output`);
    return stage.outputSchema.parse(await getJson(this.deps.storage, run.outputRef, z.unknown()));
  }

  private async createRunWithInput(
    tx: Prisma.TransactionClient,
    params: {
      episodeId: string;
      stage: AnyStage;
      key: string;
      inputHash: string;
      input: unknown;
      status: 'queued' | 'awaiting_approval';
      attempt: number;
    },
  ): Promise<StageRun> {
    const run = await tx.stageRun.create({
      data: {
        episodeId: params.episodeId,
        stage: params.stage.name,
        stageVersion: params.stage.version,
        idempotencyKey: params.key,
        inputHash: params.inputHash,
        status: params.status,
        attempt: params.attempt,
      },
    });
    const inputRef = storageKeys.stageRunFile(
      params.episodeId,
      params.stage.name,
      run.id,
      'input.json',
    );
    await putJson(this.deps.storage, inputRef, params.input);
    return tx.stageRun.update({ where: { id: run.id }, data: { inputRef } });
  }
}

async function setStatus(
  client: Prisma.TransactionClient | Db,
  episodeId: string,
  status: string,
): Promise<void> {
  await client.episode.update({ where: { id: episodeId }, data: { status: toStatus(status) } });
}

function countExecutions(client: Prisma.TransactionClient | Db, key: string): Promise<number> {
  return client.stageRun.count({
    where: { idempotencyKey: key, reusedFromId: null, status: { not: 'awaiting_approval' } },
  });
}
