import { FatalError } from "./errors";

/**
 * Ordered stages per pipeline. The documentary pipeline grows as milestones land;
 * stage names come from STAGE_NAMES so nothing is renamed later.
 */
export const PIPELINES = {
  documentary: [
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
  ],
  /** Milestone 0 gate: three dummy stages that exercise retries, resume and the budget guard. */
  "m0-demo": ["test.a", "test.b", "test.c"],
  /** Engine tests: an approval checkpoint between two dummy stages (gate supplied by the test). */
  "m0-gate-demo": ["test.a", "gate.topic", "test.c"],
} as const satisfies Record<string, readonly string[]>;

export type PipelineName = keyof typeof PIPELINES;

export function getPipeline(name: string): readonly string[] {
  const pipeline = (PIPELINES as Record<string, readonly string[]>)[name];
  if (!pipeline) throw new FatalError(`Unknown pipeline "${name}"`);
  return pipeline;
}
