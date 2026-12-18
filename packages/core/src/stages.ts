import type { ApprovalGate, Database, Episode } from "@tbbe/db";
import type { Storage } from "@tbbe/storage";
import type { z } from "zod";
import type { EpisodeBudget } from "./budget";
import type { StudioConfig } from "./config";
import { FatalError } from "./errors";
import type { Logger } from "./logger";
import type { Providers } from "./providers";

/** Every stage the full system will have. Later milestones implement the rest without renaming. */
export const STAGE_NAMES = [
  // Milestone 1
  "topic.discover",
  "topic.score",
  "gate.topic",
  "research.plan",
  "research.collect",
  "script.draft",
  "script.factcheck",
  "script.revise",
  "script.lint",
  "gate.script",
  // Later milestones
  "scenes.plan",
  "voice.generate",
  "visuals.plan",
  "visuals.generate",
  "render.assemble",
  "packaging.generate",
  "shorts.cut",
  "qa.run",
  "gate.final",
  "publish.upload",
] as const;

export type StageName = (typeof STAGE_NAMES)[number];

export const GATE_FOR_STAGE: Record<string, ApprovalGate> = {
  "gate.topic": "topic",
  "gate.script": "script",
  "gate.final": "final",
};

export interface StageContext<I> {
  episode: Episode;
  episodeId: string;
  runId: string;
  /** 1 on the first execution of this stage for this input, 2 on the next, and so on. */
  attempt: number;
  input: I;
  db: Database;
  storage: Storage;
  providers: Providers;
  budget: EpisodeBudget;
  config: StudioConfig;
  logger: Logger;
  signal: AbortSignal;
}

interface BaseDefinition<I, O> {
  name: string;
  version: number;
  description: string;
  input: z.ZodType<I>;
  output: z.ZodType<O>;
}

export interface StageDefinition<I = any, O = any> extends BaseDefinition<I, O> {
  kind: "stage";
  /** True if the stage may spend money; such stages must route calls through ctx.budget. */
  paid: boolean;
  run(ctx: StageContext<I>): Promise<O>;
}

export interface GateDefinition<I = any, O = any> extends BaseDefinition<I, O> {
  kind: "gate";
  gate: ApprovalGate;
  /** Builds the gate's output from the pending input and the approval payload. */
  resolve(args: { input: I; payload: Record<string, unknown>; notes?: string }): O;
  /** Where to send the episode when changes are requested. */
  onChangesRequested?(args: { input: I; payload: Record<string, unknown>; notes?: string }): {
    stage: string;
    input: unknown;
  };
}

export type AnyStageDefinition = StageDefinition | GateDefinition;

export function isGate(def: AnyStageDefinition): def is GateDefinition {
  return def.kind === "gate";
}

const RESERVED = new Set<string>(STAGE_NAMES);

export class StageRegistry {
  private readonly defs = new Map<string, AnyStageDefinition>();

  register(def: AnyStageDefinition): this {
    if (!RESERVED.has(def.name) && !def.name.startsWith("test.")) {
      throw new FatalError(`"${def.name}" is not a reserved stage name. Add it to STAGE_NAMES first.`);
    }
    if (def.kind === "gate" && GATE_FOR_STAGE[def.name] !== def.gate) {
      throw new FatalError(`Gate stage "${def.name}" must use gate "${GATE_FOR_STAGE[def.name]}"`);
    }
    if (this.defs.has(def.name)) throw new FatalError(`Stage "${def.name}" is registered twice`);
    this.defs.set(def.name, def);
    return this;
  }

  has(name: string): boolean {
    return this.defs.has(name);
  }

  get(name: string): AnyStageDefinition {
    const def = this.defs.get(name);
    if (!def) throw new FatalError(`Stage "${name}" is not implemented yet`);
    return def;
  }

  list(): AnyStageDefinition[] {
    return [...this.defs.values()];
  }
}
