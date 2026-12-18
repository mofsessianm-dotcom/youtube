import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { estimateLlmCall } from '../budget/budgeted';
import { RetryableError } from '../errors';
import type { LlmCallOptions, LlmMessage } from '../providers/types';
import { defineStage } from './types';

/**
 * The selftest pipeline: the milestone 0 dummy stages A → B → C, kept as a permanent engine
 * health check. A makes one paid (mock) LLM call through the budget guard, B fails its first
 * attempt with a retryable error, C runs long enough to be killed mid-stage.
 */

export const selftestParamsSchema = z.object({
  /** B throws a retryable error on its first attempt. */
  failBOnFirstAttempt: z.boolean().default(true),
  /** How long C runs, so there is time to kill the worker while it does. */
  cDurationMs: z.number().int().min(0).max(600_000).default(3_000),
  /** Label that keeps demo episodes' inputs (and keys) distinct. */
  label: z.string().default('selftest'),
});

export type SelftestParams = z.infer<typeof selftestParamsSchema>;

const greetingSchema = z.object({ greeting: z.string().min(1) });

const SELFTEST_CALL: { messages: LlmMessage[]; options: LlmCallOptions } = {
  messages: [
    { role: 'user', content: 'Reply with a one-line greeting for the pipeline selftest.' },
  ],
  options: { model: 'claude-sonnet-5-5', maxTokens: 2_000, purpose: 'selftest.a' },
};

const aOutputSchema = z.object({
  params: selftestParamsSchema,
  greeting: z.string(),
});

export const selftestA = defineStage({
  name: 'selftest.a',
  version: 1,
  milestone: 0,
  paid: true,
  inputSchema: selftestParamsSchema,
  outputSchema: aOutputSchema,
  estimateCost: (_input, config) => ({
    usd: estimateLlmCall(config.pricing, SELFTEST_CALL.messages, SELFTEST_CALL.options),
    note: 'one LLM call, worst case',
  }),
  async run(ctx) {
    const result = await ctx.providers.llm.completeJson(
      greetingSchema,
      SELFTEST_CALL.messages,
      SELFTEST_CALL.options,
    );
    ctx.logger.info({ usage: result.usage }, 'selftest.a: paid call recorded');
    return { params: ctx.input, greeting: result.data.greeting };
  },
});

const bOutputSchema = aOutputSchema.extend({ bChecked: z.literal(true) });

export const selftestB = defineStage({
  name: 'selftest.b',
  version: 1,
  milestone: 0,
  inputSchema: aOutputSchema,
  outputSchema: bOutputSchema,
  async run(ctx) {
    if (ctx.input.params.failBOnFirstAttempt && ctx.attempt === 1) {
      throw new RetryableError(
        'Simulated HTTP 503 from a flaky provider (selftest.b fails its first attempt on purpose)',
        { status: 503 },
      );
    }
    return { ...ctx.input, bChecked: true as const };
  },
});

const cOutputSchema = bOutputSchema.extend({ cRanForMs: z.number().int() });

export const selftestC = defineStage({
  name: 'selftest.c',
  version: 1,
  milestone: 0,
  inputSchema: bOutputSchema,
  outputSchema: cOutputSchema,
  async run(ctx) {
    const total = ctx.input.params.cDurationMs;
    ctx.logger.info(
      { durationMs: total },
      'selftest.c: started (kill the worker now to test resume)',
    );
    const step = 100;
    for (let elapsed = 0; elapsed < total; elapsed += step) {
      if (ctx.signal.aborted) throw new RetryableError('selftest.c aborted by shutdown');
      await sleep(Math.min(step, total - elapsed));
    }
    return { ...ctx.input, cRanForMs: total };
  },
});
