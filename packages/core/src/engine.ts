import { UnrecoverableError, type Job } from "bullmq";
import {
  approvals,
  episodes,
  eq,
  sql,
  stageRuns,
  type ApprovalDecision,
  type ApprovalGate,
  type Database,
  type Episode,
  type NewEpisode,
  type StageRun,
} from "@tbbe/db";
import type { Storage } from "@tbbe/storage";
import { BudgetService } from "./budget";
import type { StudioConfig } from "./config";
import { BudgetExceededError, FatalError, errorMessage, isRetryable } from "./errors";
import { hashJson, idempotencyKey } from "./hash";
import type { Logger } from "./logger";
import { getPipeline } from "./pipelines";
import type { Providers } from "./providers";
import type { ControlJobData, PipelineJobData, PipelineQueue, StageJobData } from "./queue";
import { isGate, type GateDefinition, type StageRegistry } from "./stages";

export interface EngineDeps {
  db: Database;
  storage: Storage;
  queue: PipelineQueue;
  registry: StageRegistry;
  providers: Providers;
  config: StudioConfig;
  logger: Logger;
  /** Overrides config/providers.json retries (tests use short delays). */
  retry?: { attempts?: number; baseDelayMs?: number };
}

export const storageKeys = {
  initialInput: (episodeId: string) => `episodes/${episodeId}/initial-input.json`,
  stageInput: (episodeId: string, stage: string, inputHash: string) =>
    `episodes/${episodeId}/inputs/${stage}/${inputHash}.json`,
  stageOutput: (episodeId: string, stage: string, key: string) => `episodes/${episodeId}/outputs/${stage}/${key}.json`,
  pendingGate: (episodeId: string, gate: ApprovalGate) => `episodes/${episodeId}/gates/${gate}-pending.json`,
};

type EpisodePatch = Partial<Pick<NewEpisode, "status" | "currentStage" | "lastError" | "runToken">>;

/**
 * Runs pipelines stage by stage. Each stage execution is keyed by
 * (episode, stage, stage version, input hash); a finished key is reused, never re-run.
 */
export class PipelineEngine {
  readonly budget: BudgetService;
  private readonly attempts: number;
  private readonly baseDelayMs: number;
  private readonly shutdown = new AbortController();

  constructor(private readonly deps: EngineDeps) {
    this.budget = new BudgetService(deps.db);
    this.attempts = deps.retry?.attempts ?? deps.config.providers.retries.attempts;
    this.baseDelayMs = deps.retry?.baseDelayMs ?? deps.config.providers.retries.baseDelayMs;
  }

  /** Signals running stages to stop (worker shutdown). */
  abortAll(): void {
    this.shutdown.abort();
  }

  async handle(job: Job<PipelineJobData>): Promise<unknown> {
    const data = job.data;
    if (data.kind === "stage") return this.processStage(job as Job<StageJobData>);
    try {
      return await this.handleControl(data);
    } catch (err) {
      if (isRetryable(err)) throw err;
      const message = errorMessage(err);
      // A failed approval leaves the episode waiting; a failed start/resume/re-run is shown on the episode.
      if (data.action !== "approve") {
        await this.setEpisode(data.episodeId, { status: "failed", lastError: `${data.action}: ${message}` }).catch(() => {});
      }
      throw new UnrecoverableError(message);
    }
  }

  async handleControl(data: ControlJobData): Promise<unknown> {
    switch (data.action) {
      case "start":
        return this.startEpisode(data.episodeId, data.input ?? {});
      case "resume":
        return this.resumeEpisode(data.episodeId);
      case "rerun":
        return this.rerunEpisode(data.episodeId);
      case "approve":
        if (!data.gate || !data.decision) throw new FatalError("An approval needs a gate and a decision");
        return this.decideGate(data.episodeId, data.gate, data.decision, data.payload ?? {}, data.notes);
    }
  }

  // ------------------------------------------------------------ control actions

  async startEpisode(episodeId: string, input: unknown): Promise<{ started: string }> {
    const episode = await this.loadEpisode(episodeId);
    const pipeline = this.pipelineFor(episode);
    await this.deps.storage.putJson(storageKeys.initialInput(episodeId), input);
    await this.enqueue(episode, pipeline[0]!, input);
    return { started: pipeline[0]! };
  }

  /** Starts again from the first stage; finished stages are reused through their idempotency keys. */
  async rerunEpisode(episodeId: string): Promise<{ rerun: true }> {
    const episode = await this.bumpRunToken(episodeId);
    const pipeline = this.pipelineFor(episode);
    const input = await this.deps.storage.getJson(storageKeys.initialInput(episodeId));
    await this.enqueue(episode, pipeline[0]!, input);
    return { rerun: true };
  }

  /** Walks the pipeline and queues the first stage without a finished run for its current input. */
  async resumeEpisode(episodeId: string): Promise<Record<string, unknown>> {
    const episode = await this.bumpRunToken(episodeId);
    const pipeline = this.pipelineFor(episode);
    let input: unknown = await this.deps.storage.getJson(storageKeys.initialInput(episodeId));
    for (const stage of pipeline) {
      const def = this.deps.registry.get(stage);
      const parsed = def.input.parse(input);
      const run = await this.findRun(idempotencyKey(episodeId, stage, def.version, hashJson(parsed)));
      if (run?.status === "succeeded" && run.outputRef) {
        input = await this.deps.storage.getJson(run.outputRef);
        continue;
      }
      if (isGate(def)) {
        await this.enterGate(episode, def, input);
        return { waitingAt: stage };
      }
      await this.enqueue(episode, stage, input);
      return { resumedAt: stage };
    }
    await this.setEpisode(episodeId, { status: "completed", currentStage: null, lastError: null });
    return { completed: true };
  }

  async decideGate(
    episodeId: string,
    gate: ApprovalGate,
    decision: ApprovalDecision,
    payload: Record<string, unknown>,
    notes?: string,
  ): Promise<Record<string, unknown>> {
    const episode = await this.loadEpisode(episodeId);
    const stage = `gate.${gate}`;
    const def = this.deps.registry.get(stage);
    if (!isGate(def)) throw new FatalError(`${stage} is not a gate`);
    if (episode.status !== `awaiting_${gate}_approval`) {
      throw new FatalError(`Episode is not waiting for ${gate} approval (status: ${episode.status})`);
    }
    const pendingRef = storageKeys.pendingGate(episodeId, gate);
    const pending = def.input.parse(await this.deps.storage.getJson(pendingRef));
    await this.deps.db.insert(approvals).values({ episodeId, gate, decision, notes: notes ?? null, payload });

    if (decision === "rejected") {
      await this.setEpisode(episodeId, {
        status: "canceled",
        lastError: notes ? `Rejected at ${gate} approval: ${notes}` : `Rejected at ${gate} approval`,
      });
      return { canceled: true };
    }

    if (decision === "changes_requested") {
      if (!def.onChangesRequested) throw new FatalError(`${stage} does not support change requests`);
      const target = def.onChangesRequested({ input: pending, payload, notes });
      const fresh = await this.bumpRunToken(episodeId);
      await this.enqueue(fresh, target.stage, target.input);
      return { sentBackTo: target.stage };
    }

    const output = def.output.parse(def.resolve({ input: pending, payload, notes }));
    const inputHash = hashJson(pending);
    const key = idempotencyKey(episodeId, stage, def.version, inputHash);
    const outputRef = storageKeys.stageOutput(episodeId, stage, key);
    await this.deps.storage.putJson(outputRef, output);
    const now = new Date();
    await this.deps.db
      .insert(stageRuns)
      .values({
        episodeId,
        stage,
        stageVersion: def.version,
        idempotencyKey: key,
        inputHash,
        status: "succeeded",
        attempt: 1,
        inputRef: pendingRef,
        outputRef,
        startedAt: now,
        finishedAt: now,
      })
      .onConflictDoUpdate({
        target: stageRuns.idempotencyKey,
        set: { status: "succeeded", outputRef, finishedAt: now, error: null },
      });
    await this.setEpisode(episodeId, { status: "running", lastError: null });
    await this.advance(await this.loadEpisode(episodeId), stage, output);
    return { approved: stage };
  }

  // ------------------------------------------------------------ stage execution

  async processStage(job: Job<StageJobData>): Promise<unknown> {
    const { episodeId, stage, inputRef } = job.data;
    const { db, storage } = this.deps;
    const log = this.deps.logger.child({ episodeId, stage, jobId: job.id });

    const episode = await this.loadEpisode(episodeId);
    if (episode.status === "canceled") {
      log.info("episode canceled; skipping stage");
      return { skipped: "canceled" };
    }

    const def = this.deps.registry.get(stage);
    if (isGate(def)) throw new UnrecoverableError(`${stage} is a gate and cannot run as a job`);

    let input: unknown;
    try {
      input = def.input.parse(await storage.getJson(inputRef));
    } catch (err) {
      await this.setEpisode(episodeId, { status: "failed", lastError: `${stage}: ${errorMessage(err)}` });
      throw new UnrecoverableError(errorMessage(err));
    }

    const inputHash = hashJson(input);
    const key = idempotencyKey(episodeId, stage, def.version, inputHash);
    let run = await this.findRun(key);

    if (run?.status === "succeeded" && run.outputRef) {
      log.info({ runId: run.id }, "reusing finished stage output");
      await this.advance(episode, stage, await storage.getJson(run.outputRef));
      return { reused: true, runId: run.id };
    }

    if (!run) {
      [run] = await db
        .insert(stageRuns)
        .values({ episodeId, stage, stageVersion: def.version, idempotencyKey: key, inputHash, inputRef })
        .onConflictDoNothing({ target: stageRuns.idempotencyKey })
        .returning();
      run ??= await this.findRun(key);
      if (!run) throw new FatalError(`Could not create a run for ${stage}`);
    }

    const [started] = await db
      .update(stageRuns)
      .set({
        status: "running",
        attempt: sql`${stageRuns.attempt} + 1`,
        startedAt: new Date(),
        finishedAt: null,
        error: null,
      })
      .where(eq(stageRuns.id, run.id))
      .returning();
    if (!started) throw new FatalError(`Run ${run.id} disappeared`);
    await this.setEpisode(episodeId, { status: "running", currentStage: stage, lastError: null });

    const controller = new AbortController();
    const onShutdown = () => controller.abort();
    this.shutdown.signal.addEventListener("abort", onShutdown);
    const runLog = log.child({ runId: started.id, attempt: started.attempt });

    try {
      const raw = await def.run({
        episode,
        episodeId,
        runId: started.id,
        attempt: started.attempt,
        input,
        db,
        storage,
        providers: this.deps.providers,
        budget: this.budget.forRun(episodeId, started.id),
        config: this.deps.config,
        logger: runLog,
        signal: controller.signal,
      });
      const output = def.output.parse(raw);
      const outputRef = storageKeys.stageOutput(episodeId, stage, key);
      await storage.putJson(outputRef, output);
      await db
        .update(stageRuns)
        .set({ status: "succeeded", outputRef, finishedAt: new Date(), error: null })
        .where(eq(stageRuns.id, started.id));
      runLog.info("stage succeeded");
      await this.advance(await this.loadEpisode(episodeId), stage, output);
      return { runId: started.id };
    } catch (err) {
      const message = errorMessage(err);
      const finishedAt = new Date();

      if (err instanceof BudgetExceededError) {
        await db
          .update(stageRuns)
          .set({ status: "paused_budget", error: message, finishedAt })
          .where(eq(stageRuns.id, started.id));
        await this.setEpisode(episodeId, { status: "paused_budget", lastError: message });
        runLog.warn(message);
        throw new UnrecoverableError(message);
      }

      const retryable = isRetryable(err);
      const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (!retryable || finalAttempt) {
        await db.update(stageRuns).set({ status: "failed", error: message, finishedAt }).where(eq(stageRuns.id, started.id));
        await this.setEpisode(episodeId, { status: "failed", lastError: `${stage}: ${message}` });
        runLog.error({ err: message, retryable }, "stage failed");
        if (!retryable) throw new UnrecoverableError(message);
        throw err;
      }

      await db
        .update(stageRuns)
        .set({ status: "queued", error: `Will retry after: ${message}` })
        .where(eq(stageRuns.id, started.id));
      runLog.warn({ err: message }, "stage failed; will retry");
      throw err;
    } finally {
      this.shutdown.signal.removeEventListener("abort", onShutdown);
    }
  }

  // ------------------------------------------------------------ helpers

  private async advance(episode: Episode, stage: string, output: unknown): Promise<void> {
    const pipeline = this.pipelineFor(episode);
    const index = pipeline.indexOf(stage);
    if (index === -1) throw new FatalError(`${stage} is not part of the ${episode.pipeline} pipeline`);
    const next = pipeline[index + 1];
    if (!next) {
      await this.setEpisode(episode.id, { status: "completed", currentStage: null, lastError: null });
      this.deps.logger.info({ episodeId: episode.id }, "pipeline completed");
      return;
    }
    const def = this.deps.registry.get(next);
    if (isGate(def)) {
      await this.enterGate(episode, def, output);
      return;
    }
    await this.enqueue(episode, next, output);
  }

  private async enterGate(episode: Episode, def: GateDefinition, input: unknown): Promise<void> {
    const pending = def.input.parse(input);
    await this.deps.storage.putJson(storageKeys.pendingGate(episode.id, def.gate), pending);
    await this.setEpisode(episode.id, { status: `awaiting_${def.gate}_approval`, currentStage: def.name });
  }

  private async enqueue(episode: Episode, stage: string, input: unknown): Promise<void> {
    const inputHash = hashJson(input);
    const inputRef = storageKeys.stageInput(episode.id, stage, inputHash);
    await this.deps.storage.putJson(inputRef, input);
    // Same episode, stage, input and run token = same job, so duplicate sends are ignored.
    const jobId = `${episode.id}__${stage}__${inputHash.slice(0, 16)}__t${episode.runToken}`;
    await this.deps.queue.add(
      stage,
      { kind: "stage", episodeId: episode.id, stage, inputRef, runToken: episode.runToken },
      {
        jobId,
        attempts: this.attempts,
        backoff: { type: "exponential", delay: this.baseDelayMs },
        removeOnComplete: { count: 2000 },
        removeOnFail: { count: 2000 },
      },
    );
    await this.setEpisode(episode.id, { status: "running", currentStage: stage });
  }

  private pipelineFor(episode: Episode): readonly string[] {
    const pipeline = getPipeline(episode.pipeline);
    const missing = pipeline.filter((stage) => !this.deps.registry.has(stage));
    if (missing.length > 0) {
      throw new FatalError(`The ${episode.pipeline} pipeline needs stages that are not built yet: ${missing.join(", ")}`);
    }
    return pipeline;
  }

  private async loadEpisode(episodeId: string): Promise<Episode> {
    const [episode] = await this.deps.db.select().from(episodes).where(eq(episodes.id, episodeId));
    if (!episode) throw new FatalError(`Episode ${episodeId} not found`);
    return episode;
  }

  private async findRun(key: string): Promise<StageRun | undefined> {
    const [run] = await this.deps.db.select().from(stageRuns).where(eq(stageRuns.idempotencyKey, key));
    return run;
  }

  private async bumpRunToken(episodeId: string): Promise<Episode> {
    const [episode] = await this.deps.db
      .update(episodes)
      .set({ runToken: sql`${episodes.runToken} + 1`, updatedAt: new Date() })
      .where(eq(episodes.id, episodeId))
      .returning();
    if (!episode) throw new FatalError(`Episode ${episodeId} not found`);
    return episode;
  }

  private async setEpisode(episodeId: string, patch: EpisodePatch): Promise<void> {
    await this.deps.db
      .update(episodes)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(episodes.id, episodeId));
  }
}
