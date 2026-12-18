import { setTimeout as sleep } from "node:timers/promises";
import { RetryableError, type StageDefinition } from "@tbbe/core";
import { z } from "zod";

/**
 * Dummy stages for the milestone 0 gate. They exercise the engine without
 * spending money: B fails once on purpose, C sleeps (so a worker can be killed
 * mid-stage) and then makes a pretend paid call through the budget guard.
 */
export const DemoInput = z.object({
  /** Stage B throws a retryable error on its first execution. */
  failFirstAttempt: z.boolean().default(false),
  /** How long stage C runs before finishing. */
  cSleepMs: z.number().int().min(0).max(600_000).default(0),
  /** The budget estimate stage C checks before its pretend paid call. */
  cChargeEstimateUsd: z.number().nonnegative().default(0.001),
  /** What stage C records as actually spent. */
  cChargeUsd: z.number().nonnegative().default(0.001),
  completed: z.array(z.string()).default([]),
});
export type DemoInput = z.infer<typeof DemoInput>;

export const testStageA: StageDefinition<DemoInput, DemoInput> = {
  kind: "stage",
  name: "test.a",
  version: 1,
  description: "Dummy stage A: passes its input through.",
  paid: false,
  input: DemoInput,
  output: DemoInput,
  async run(ctx) {
    ctx.logger.info("test.a running");
    return { ...ctx.input, completed: [...ctx.input.completed, "test.a"] };
  },
};

export const testStageB: StageDefinition<DemoInput, DemoInput> = {
  kind: "stage",
  name: "test.b",
  version: 1,
  description: "Dummy stage B: fails once with a retryable error when asked to.",
  paid: false,
  input: DemoInput,
  output: DemoInput,
  async run(ctx) {
    if (ctx.input.failFirstAttempt && ctx.attempt === 1) {
      throw new RetryableError("Simulated transient failure in test.b (first attempt)");
    }
    return { ...ctx.input, completed: [...ctx.input.completed, "test.b"] };
  },
};

export const testStageC: StageDefinition<DemoInput, DemoInput> = {
  kind: "stage",
  name: "test.c",
  version: 1,
  description: "Dummy stage C: runs for a while, then makes a pretend paid call through the budget guard.",
  paid: true,
  input: DemoInput,
  output: DemoInput,
  async run(ctx) {
    if (ctx.input.cSleepMs > 0) await sleep(ctx.input.cSleepMs, undefined, { signal: ctx.signal });
    await ctx.budget.charge(ctx.input.cChargeEstimateUsd);
    await ctx.budget.record({ provider: "mock", model: "dummy", unit: "call", quantity: 1, usd: ctx.input.cChargeUsd });
    return { ...ctx.input, completed: [...ctx.input.completed, "test.c"] };
  },
};

export const TEST_STAGES = [testStageA, testStageB, testStageC];
