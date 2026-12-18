import { z } from 'zod';
import { PricingError } from '../errors';
import type { LlmAttempt, LlmUsage } from '../providers/types';
import { loadJsonConfig } from './load';

const rate = z.number().nonnegative();

const llmTierSchema = z.object({
  /** The tier applies to prompts up to this many tokens; the last tier has no limit. */
  maxPromptTokens: z.number().int().positive().optional(),
  inputPerMTok: rate,
  outputPerMTok: rate,
  /** Prompt-caching rates. Pricing cached tokens without the matching rate fails. */
  cacheReadPerMTok: rate.optional(),
  /** 5-minute cache write. */
  cacheWritePerMTok: rate.optional(),
  /** 1-hour cache write. */
  cacheWrite1hPerMTok: rate.optional(),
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
  /** Documented server-side fallback targets per model; estimates assume the dearest of them. */
  fallbacks: z.record(z.string(), z.array(z.string())).default({}),
  tools: z.object({
    web_search: z.object({ usdPer1000Requests: rate, note: z.string().optional() }),
    web_fetch: z.object({ usdPer1000Requests: rate, note: z.string().optional() }),
  }),
  youtube: z.object({
    usdPerUnit: rate,
    dailyUnitQuota: z.number().int().positive(),
    dailySearchCalls: z.number().int().positive(),
    resetTimeZone: z.string().default('America/Los_Angeles'),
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

type Tier = z.infer<typeof llmTierSchema>;

function tierFor(pricing: Pricing, model: string, promptTokens: number): Tier {
  const entry = pricing.llm[model];
  if (!entry) throw new PricingError(`No price for model "${model}" in config/pricing.json`);
  return (
    entry.tiers.find((t) => t.maxPromptTokens === undefined || promptTokens <= t.maxPromptTokens) ??
    entry.tiers.at(-1)!
  );
}

/** The configured model with the highest input+output rates (used for unknown models). */
export function dearestModel(pricing: Pricing): string {
  let best: { model: string; cost: number } | null = null;
  for (const [model, entry] of Object.entries(pricing.llm)) {
    for (const tier of entry.tiers) {
      const cost = tier.inputPerMTok + tier.outputPerMTok;
      if (!best || cost > best.cost) best = { model, cost };
    }
  }
  if (!best) throw new PricingError('config/pricing.json lists no models');
  return best.model;
}

const perMTok = (tokens: number, usdPerMTok: number) => (tokens * usdPerMTok) / 1_000_000;

/**
 * Prices one model attempt from the provider's usage fields. Lines with zero quantity are
 * skipped. Throws PricingError for an unknown model or a cache rate that isn't configured.
 */
export function priceLlmUsage(
  pricing: Pricing,
  provider: string,
  model: string,
  usage: LlmUsage,
): CostLine[] {
  const cacheRead = usage.cacheReadInputTokens ?? 0;
  const cacheWrite = usage.cacheCreationInputTokens ?? 0;
  const cacheWrite1h = usage.cacheCreation1hInputTokens ?? 0;
  const tier = tierFor(pricing, model, usage.inputTokens + cacheRead + cacheWrite + cacheWrite1h);
  const line = (unit: string, quantity: number, usd: number): CostLine => ({
    provider,
    model,
    unit,
    quantity,
    usd,
  });
  const needRate = (value: number | undefined, what: string): number => {
    if (value === undefined) {
      throw new PricingError(`No ${what} price for "${model}" in config/pricing.json`);
    }
    return value;
  };
  const lines: CostLine[] = [
    line('input_tokens', usage.inputTokens, perMTok(usage.inputTokens, tier.inputPerMTok)),
    line('output_tokens', usage.outputTokens, perMTok(usage.outputTokens, tier.outputPerMTok)),
  ];
  if (cacheRead > 0) {
    const r = needRate(tier.cacheReadPerMTok, 'cache-read');
    lines.push(line('cache_read_input_tokens', cacheRead, perMTok(cacheRead, r)));
  }
  if (cacheWrite > 0) {
    const r = needRate(tier.cacheWritePerMTok, 'cache-write');
    lines.push(line('cache_creation_input_tokens', cacheWrite, perMTok(cacheWrite, r)));
  }
  if (cacheWrite1h > 0) {
    const r = needRate(tier.cacheWrite1hPerMTok, '1-hour cache-write');
    lines.push(line('cache_creation_1h_input_tokens', cacheWrite1h, perMTok(cacheWrite1h, r)));
  }
  const searches = usage.webSearchRequests ?? 0;
  if (searches > 0) {
    const usd = (searches * pricing.tools.web_search.usdPer1000Requests) / 1000;
    lines.push(line('web_search_requests', searches, usd));
  }
  const fetches = usage.webFetchRequests ?? 0;
  if (fetches > 0) {
    const usd = (fetches * pricing.tools.web_fetch.usdPer1000Requests) / 1000;
    lines.push(line('web_fetch_requests', fetches, usd));
  }
  return lines.filter((l) => l.quantity > 0);
}

/**
 * Prices every attempt of a call (a refusal fallback bills each attempt at the rates of the
 * model that ran it). A model missing from pricing.json is priced at the dearest configured
 * rate, so spend is never under-recorded; `onUnknownModel` reports it.
 */
export function priceLlmAttempts(
  pricing: Pricing,
  provider: string,
  attempts: readonly LlmAttempt[],
  onUnknownModel?: (model: string, pricedAs: string) => void,
): CostLine[] {
  return attempts.flatMap((attempt) => {
    if (pricing.llm[attempt.model]) {
      return priceLlmUsage(pricing, provider, attempt.model, attempt.usage);
    }
    const pricedAs = dearestModel(pricing);
    onUnknownModel?.(attempt.model, pricedAs);
    return priceLlmUsage(pricing, provider, pricedAs, attempt.usage).map((l) => ({
      ...l,
      model: attempt.model,
      unit: `${l.unit}@${pricedAs}`,
    }));
  });
}

/**
 * A deliberately high estimate for the budget guard: the prompt at the tier its size falls in,
 * the full max_tokens of output and every allowed web search, at the rates of the model or its
 * dearest documented fallback.
 */
export function estimateLlmCostUsd(
  pricing: Pricing,
  model: string,
  request: { promptTokens: number; maxOutputTokens: number; maxWebSearches?: number },
): number {
  const candidates = [model, ...(pricing.fallbacks[model] ?? [])].filter((m) => pricing.llm[m]);
  if (candidates.length === 0) tierFor(pricing, model, 0); // throws the usual PricingError
  const tokenCost = Math.max(
    ...candidates.map((m) => {
      const tier = tierFor(pricing, m, request.promptTokens);
      return (
        perMTok(request.promptTokens, tier.inputPerMTok) +
        perMTok(request.maxOutputTokens, tier.outputPerMTok)
      );
    }),
  );
  return (
    tokenCost + ((request.maxWebSearches ?? 0) * pricing.tools.web_search.usdPer1000Requests) / 1000
  );
}

/** Rough upper bound on tokens for an estimate: about 3 characters per token. */
export function approxTokens(text: string): number {
  return Math.ceil(text.length / 3);
}

export function sumUsd(lines: readonly CostLine[]): number {
  return lines.reduce((total, line) => total + line.usd, 0);
}
