import { z } from 'zod';
import { PricingError } from '../errors';
import type { LlmUsage } from '../providers/types';
import { loadJsonConfig } from './load';

const rate = z.number().nonnegative();

const llmTierSchema = z.object({
  /** The tier applies to prompts up to this many tokens; the last tier has no limit. */
  maxPromptTokens: z.number().int().positive().optional(),
  inputPerMTok: rate,
  outputPerMTok: rate,
  /** Prompt-caching rates. Left unset until caching is used; pricing cached tokens then fails. */
  cacheReadPerMTok: rate.optional(),
  cacheWritePerMTok: rate.optional(),
  note: z.string().optional(),
});

export const pricingSchema = z.object({
  sourceUrl: z.url(),
  checkedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD'),
  note: z.string().optional(),
  currency: z.literal('USD'),
  llm: z.record(
    z.string(),
    z.object({
      tiers: z
        .array(llmTierSchema)
        .min(1)
        .refine((tiers) => tiers.slice(0, -1).every((t) => t.maxPromptTokens !== undefined), {
          message: 'every tier except the last needs maxPromptTokens',
        }),
    }),
  ),
  tools: z.object({
    web_search: z.object({ usdPer1000Requests: rate, note: z.string().optional() }),
    web_fetch: z.object({ usdPer1000Requests: rate, note: z.string().optional() }),
  }),
  youtube: z.object({
    usdPerUnit: rate,
    dailyUnitQuota: z.number().int().positive(),
    dailySearchCalls: z.number().int().positive(),
    note: z.string().optional(),
  }),
});

export type Pricing = z.infer<typeof pricingSchema>;

export function loadPricing(relativePath = 'config/pricing.json'): Pricing {
  return loadJsonConfig(relativePath, pricingSchema);
}

/** One CostEntry's worth: a provider, a unit, a quantity and its price. */
export interface CostLine {
  provider: string;
  model: string | null;
  unit: string;
  quantity: number;
  usd: number;
}

function tierFor(pricing: Pricing, model: string, promptTokens: number) {
  const entry = pricing.llm[model];
  if (!entry) throw new PricingError(`No price for model "${model}" in config/pricing.json`);
  return (
    entry.tiers.find((t) => t.maxPromptTokens === undefined || promptTokens <= t.maxPromptTokens) ??
    entry.tiers.at(-1)!
  );
}

const perMTok = (tokens: number, usdPerMTok: number) => (tokens * usdPerMTok) / 1_000_000;

/** Prices an LLM call from the provider's usage fields. Lines with zero quantity are skipped. */
export function priceLlmUsage(
  pricing: Pricing,
  provider: string,
  model: string,
  usage: LlmUsage,
): CostLine[] {
  const cacheRead = usage.cacheReadInputTokens ?? 0;
  const cacheWrite = usage.cacheCreationInputTokens ?? 0;
  const tier = tierFor(pricing, model, usage.inputTokens + cacheRead + cacheWrite);
  const lines: CostLine[] = [
    {
      provider,
      model,
      unit: 'input_tokens',
      quantity: usage.inputTokens,
      usd: perMTok(usage.inputTokens, tier.inputPerMTok),
    },
    {
      provider,
      model,
      unit: 'output_tokens',
      quantity: usage.outputTokens,
      usd: perMTok(usage.outputTokens, tier.outputPerMTok),
    },
  ];
  if (cacheRead > 0) {
    if (tier.cacheReadPerMTok === undefined)
      throw new PricingError(`No cache-read price for "${model}" in config/pricing.json`);
    lines.push({
      provider,
      model,
      unit: 'cache_read_input_tokens',
      quantity: cacheRead,
      usd: perMTok(cacheRead, tier.cacheReadPerMTok),
    });
  }
  if (cacheWrite > 0) {
    if (tier.cacheWritePerMTok === undefined)
      throw new PricingError(`No cache-write price for "${model}" in config/pricing.json`);
    lines.push({
      provider,
      model,
      unit: 'cache_creation_input_tokens',
      quantity: cacheWrite,
      usd: perMTok(cacheWrite, tier.cacheWritePerMTok),
    });
  }
  const searches = usage.webSearchRequests ?? 0;
  if (searches > 0) {
    lines.push({
      provider,
      model,
      unit: 'web_search_requests',
      quantity: searches,
      usd: (searches * pricing.tools.web_search.usdPer1000Requests) / 1000,
    });
  }
  const fetches = usage.webFetchRequests ?? 0;
  if (fetches > 0) {
    lines.push({
      provider,
      model,
      unit: 'web_fetch_requests',
      quantity: fetches,
      usd: (fetches * pricing.tools.web_fetch.usdPer1000Requests) / 1000,
    });
  }
  return lines.filter((l) => l.quantity > 0);
}

/**
 * A deliberately high estimate for the budget guard: the prompt at the tier its size falls in,
 * the full max_tokens of output and every allowed web search.
 */
export function estimateLlmCostUsd(
  pricing: Pricing,
  model: string,
  request: { promptTokens: number; maxOutputTokens: number; maxWebSearches?: number },
): number {
  const tier = tierFor(pricing, model, request.promptTokens);
  return (
    perMTok(request.promptTokens, tier.inputPerMTok) +
    perMTok(request.maxOutputTokens, tier.outputPerMTok) +
    ((request.maxWebSearches ?? 0) * pricing.tools.web_search.usdPer1000Requests) / 1000
  );
}

/** Rough upper bound on tokens for an estimate: about 3 characters per token. */
export function approxTokens(text: string): number {
  return Math.ceil(text.length / 3);
}

export function sumUsd(lines: readonly CostLine[]): number {
  return lines.reduce((total, line) => total + line.usd, 0);
}
