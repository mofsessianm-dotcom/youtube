import { type StageName, isStageName } from './names';
import type { AnyStage, StageDefinition } from './types';

export interface PipelineDefinition {
  name: string;
  stages: readonly StageName[];
  /** Episode status once every stage has succeeded. */
  completeStatus: 'completed' | 'published';
}

export class StageRegistry {
  private readonly stages = new Map<string, AnyStage>();
  private readonly pipelines = new Map<string, PipelineDefinition>();

  register<I, O>(stage: StageDefinition<I, O>): this {
    if (!isStageName(stage.name)) {
      throw new Error(`"${stage.name}" is not a reserved stage name (see stages/names.ts)`);
    }
    if (this.stages.has(stage.name)) throw new Error(`Stage "${stage.name}" is already registered`);
    if (!Number.isInteger(stage.version) || stage.version < 1) {
      throw new Error(`Stage "${stage.name}" needs an integer version >= 1`);
    }
    if (stage.isGate !== stage.name.startsWith('gate.')) {
      throw new Error(`Stage "${stage.name}": only gate.* stages may (and must) set isGate`);
    }
    this.stages.set(stage.name, stage as AnyStage);
    return this;
  }

  /** Replaces a registered stage (tests, and milestone 1 swapping placeholders for real stages). */
  replace<I, O>(stage: StageDefinition<I, O>): this {
    this.stages.delete(stage.name);
    return this.register(stage);
  }

  get(name: string): AnyStage {
    const stage = this.stages.get(name);
    if (!stage) throw new Error(`Unknown stage "${name}"`);
    return stage;
  }

  has(name: string): boolean {
    return this.stages.has(name);
  }

  list(): AnyStage[] {
    return [...this.stages.values()];
  }

  definePipeline(pipeline: PipelineDefinition): this {
    if (pipeline.stages.length === 0) throw new Error(`Pipeline "${pipeline.name}" has no stages`);
    for (const stage of pipeline.stages) this.get(stage);
    if (new Set(pipeline.stages).size !== pipeline.stages.length) {
      throw new Error(`Pipeline "${pipeline.name}" lists a stage twice`);
    }
    this.pipelines.set(pipeline.name, pipeline);
    return this;
  }

  pipeline(name: string): PipelineDefinition {
    const pipeline = this.pipelines.get(name);
    if (!pipeline) throw new Error(`Unknown pipeline "${name}"`);
    return pipeline;
  }

  pipelineNames(): string[] {
    return [...this.pipelines.keys()];
  }
}
