import type { Db } from '@tbbe/db';
import type { Storage } from '@tbbe/storage';
import type { z } from 'zod';
import type { BrandKit } from '../config/brand-kit';
import type { ModelsConfig, ScoringConfig, SourcesConfig, WritingConfig } from '../config/m1';
import type { Pricing } from '../config/pricing';
import type { runJsonTool } from '../engine/exec';
import type { Logger } from '../logger';
import type { Providers } from '../providers/types';
import type { StageName } from './names';

/** Which executor runs a stage. Informational in milestone 0; used from milestone 2. */
export type StageRuntime = 'node' | 'python' | 'remotion' | 'ffmpeg';

export interface EngineConfig {
  pricing: Pricing;
  brandKit: BrandKit;
  scoring: ScoringConfig;
  sources: SourcesConfig;
  models: ModelsConfig;
  writing: WritingConfig;
  /** Attempts per stage for retryable errors (the brief fixes this at 3). */
  maxAttempts: number;
}

export interface EpisodeInfo {
  id: string;
  slug: string;
  workingTitle: string;
  company: string | null;
  pipeline: string;
  params: unknown;
  targetMinutes: number;
}

/** What `resolveInput` can read. Everything a stage reads must flow through its input. */
export interface ResolveInputContext {
  episode: EpisodeInfo;
  /** Outputs of the stages before this one, in pipeline order. */
  outputs: ReadonlyMap<string, unknown>;
  previousStage: string | null;
  db: Db;
  storage: Storage;
  config: EngineConfig;
}

export interface StageContext<I> {
  episode: EpisodeInfo;
  episodeId: string;
  runId: string;
  stage: StageName;
  /** 1-based execution attempt for this input (counts interrupted attempts too). */
  attempt: number;
  input: I;
  logger: Logger;
  storage: Storage;
  db: Db;
  /** Budget-wrapped providers: every paid call is charged against the episode cap. */
  providers: Providers;
  config: EngineConfig;
  exec: typeof runJsonTool;
  signal: AbortSignal;
  /** Storage key for an extra file this run writes (output.json is written for you). */
  fileKey(name: string): string;
}

export interface CostEstimate {
  usd: number;
  note?: string;
}

/**
 * The stage contract. Methods (not arrow properties) so a StageDefinition<X, Y> fits where a
 * StageDefinition<unknown, unknown> is expected.
 */
export interface StageDefinition<I = unknown, O = unknown> {
  readonly name: StageName;
  /** Bump when the stage's logic changes: a new version means a new idempotency key. */
  readonly version: number;
  readonly inputSchema: z.ZodType<I>;
  readonly outputSchema: z.ZodType<O>;
  /** Waits for a human decision instead of running. */
  readonly isGate: boolean;
  /** May spend money. Paid calls still go through the budget guard either way. */
  readonly paid: boolean;
  readonly runtime: StageRuntime;
  /** The milestone that builds this stage. */
  readonly milestone: number;
  /** False for a reserved stage whose run() throws NotImplementedError. */
  readonly implemented: boolean;
  estimateCost(input: I, config: EngineConfig): CostEstimate;
  /** Gathers the stage's input. Default: the previous stage's output, or the episode params. */
  resolveInput(ctx: ResolveInputContext): unknown;
  run(ctx: StageContext<I>): Promise<O>;
  /** Gates only: turns an approval's payload (e.g. the picked topic) into the gate's output. */
  decide?(input: I, payload: unknown): O;
  /** Gates only: side effects of a decision (e.g. updating the episode with the pick). */
  onDecision?(args: GateDecision<I, O>): Promise<void>;
}

export interface GateDecision<I, O> {
  db: Db;
  episodeId: string;
  decision: 'approved' | 'rejected' | 'changes_requested';
  input: I;
  /** The gate's output on approval, else null. */
  output: O | null;
  notes: string | null;
}

export type AnyStage = StageDefinition<unknown, unknown>;

type Optional = 'isGate' | 'paid' | 'runtime' | 'implemented' | 'estimateCost' | 'resolveInput';

export function defaultResolveInput(ctx: ResolveInputContext): unknown {
  return ctx.previousStage === null ? ctx.episode.params : ctx.outputs.get(ctx.previousStage);
}

export function defineStage<I, O>(
  definition: Omit<StageDefinition<I, O>, Optional> &
    Partial<Pick<StageDefinition<I, O>, Optional>>,
): StageDefinition<I, O> {
  return {
    isGate: false,
    paid: false,
    runtime: 'node',
    implemented: true,
    estimateCost: () => ({ usd: 0 }),
    resolveInput: defaultResolveInput,
    ...definition,
  };
}
