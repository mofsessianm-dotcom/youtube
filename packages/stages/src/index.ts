import { StageRegistry } from "@tbbe/core";
import { TEST_STAGES } from "./test-stages";

export { DemoInput, TEST_STAGES, testStageA, testStageB, testStageC } from "./test-stages";

/**
 * All implemented stages. Milestone 1 adds the documentary stages here;
 * test stages are included for the milestone 0 demo pipeline and in tests.
 */
export function createRegistry(options: { includeTestStages?: boolean } = {}): StageRegistry {
  const registry = new StageRegistry();
  if (options.includeTestStages) for (const stage of TEST_STAGES) registry.register(stage);
  return registry;
}
