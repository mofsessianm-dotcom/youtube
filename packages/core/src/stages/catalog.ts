import { z } from 'zod';
import { NotImplementedError } from '../errors';
import {
  BUILT_STAGE_NAMES,
  type MAIN_STAGE_NAMES,
  RESERVED_STAGE_NAMES,
  SELFTEST_STAGE_NAMES,
  type StageName,
  isGateName,
} from './names';
import { StageRegistry } from './registry';
import { gateTopic } from './gate-topic';
import { researchCollect } from './research-collect';
import { researchPlan } from './research-plan';
import {
  gateScript,
  scriptDraft,
  scriptFactcheck,
  scriptLint,
  scriptRevise,
} from './script-stages';
import { selftestA, selftestB, selftestC } from './selftest';
import { topicDiscover } from './topic-discover';
import { topicScore } from './topic-score';
import { type StageDefinition, type StageRuntime, defineStage } from './types';

/** Facts about each main-pipeline stage from the build plan's stage table. */
const STAGE_FACTS: Record<
  (typeof MAIN_STAGE_NAMES)[number],
  { milestone: number; paid: boolean; runtime: StageRuntime }
> = {
  'topic.discover': { milestone: 1, paid: true, runtime: 'node' },
  'topic.score': { milestone: 1, paid: true, runtime: 'node' },
  'gate.topic': { milestone: 1, paid: false, runtime: 'node' },
  'research.plan': { milestone: 1, paid: true, runtime: 'node' },
  'research.collect': { milestone: 1, paid: true, runtime: 'node' },
  'script.draft': { milestone: 1, paid: true, runtime: 'node' },
  'script.factcheck': { milestone: 1, paid: true, runtime: 'node' },
  'script.revise': { milestone: 1, paid: true, runtime: 'node' },
  'script.lint': { milestone: 1, paid: false, runtime: 'node' },
  'gate.script': { milestone: 1, paid: false, runtime: 'node' },
  'scenes.plan': { milestone: 2, paid: true, runtime: 'node' },
  'voice.generate': { milestone: 2, paid: true, runtime: 'python' },
  'visuals.plan': { milestone: 3, paid: true, runtime: 'node' },
  'visuals.generate': { milestone: 3, paid: true, runtime: 'node' },
  'render.assemble': { milestone: 4, paid: false, runtime: 'remotion' },
  'packaging.generate': { milestone: 5, paid: true, runtime: 'node' },
  'shorts.cut': { milestone: 5, paid: true, runtime: 'remotion' },
  'qa.run': { milestone: 6, paid: false, runtime: 'ffmpeg' },
  'gate.final': { milestone: 6, paid: false, runtime: 'node' },
  'publish.upload': { milestone: 7, paid: false, runtime: 'node' },
};

/** A reserved stage: registered so statuses and pipelines exist, but it can't run yet. */
export function placeholderStage(name: (typeof MAIN_STAGE_NAMES)[number]): StageDefinition {
  const facts = STAGE_FACTS[name];
  return defineStage({
    name,
    version: 1,
    milestone: facts.milestone,
    paid: facts.paid,
    runtime: facts.runtime,
    implemented: false,
    inputSchema: z.unknown(),
    outputSchema: z.unknown(),
    run() {
      return Promise.reject(
        new NotImplementedError(`Stage ${name} arrives in milestone ${facts.milestone}.`),
      );
    },
  });
}

/**
 * A human approval gate. It never runs: the engine stops at it with status
 * awaiting_<gate>_approval, and an approval passes its input through as its output.
 */
export function gateStage(name: StageName): StageDefinition {
  if (!isGateName(name)) throw new Error(`${name} is not a gate`);
  const facts = STAGE_FACTS[name as (typeof MAIN_STAGE_NAMES)[number]];
  return defineStage({
    name,
    version: 1,
    milestone: facts.milestone,
    isGate: true,
    inputSchema: z.unknown(),
    outputSchema: z.unknown(),
    run() {
      return Promise.reject(new Error(`${name} is a gate: it is decided, not run`));
    },
  });
}

/** Stages built so far. Every other reserved name gets a gate or a placeholder. */
const IMPLEMENTED: StageDefinition[] = [
  topicDiscover as StageDefinition,
  topicScore as StageDefinition,
  gateTopic as StageDefinition,
  researchPlan as StageDefinition,
  researchCollect as StageDefinition,
  scriptDraft as StageDefinition,
  scriptFactcheck as StageDefinition,
  scriptRevise as StageDefinition,
  scriptLint as StageDefinition,
  gateScript as StageDefinition,
];

/** Every reserved stage, the gates, the selftest stages, and the main and selftest pipelines. */
export function createDefaultRegistry(): StageRegistry {
  const registry = new StageRegistry();
  const implemented = new Map(IMPLEMENTED.map((s) => [s.name, s]));
  for (const name of [...BUILT_STAGE_NAMES, ...RESERVED_STAGE_NAMES]) {
    registry.register(
      implemented.get(name) ?? (isGateName(name) ? gateStage(name) : placeholderStage(name)),
    );
  }
  registry.register(selftestA).register(selftestB).register(selftestC);
  // Milestone 1: the main pipeline ends at gate.script; approving the script completes the
  // episode. Later milestones extend it with the reserved stages.
  registry.definePipeline({ name: 'main', stages: BUILT_STAGE_NAMES, completeStatus: 'completed' });
  registry.definePipeline({
    name: 'selftest',
    stages: SELFTEST_STAGE_NAMES,
    completeStatus: 'completed',
  });
  return registry;
}
