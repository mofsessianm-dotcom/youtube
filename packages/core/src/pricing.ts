import type { PricingConfig } from "./config";
import { FatalError } from "./errors";
import type { LlmUsage } from "./providers";

function modelPrice(pricing: PricingConfig, model: string) {
  const price = pricing.anthropic.models[model];
  if (!price) throw new FatalError(`No price for model "${model}" in config/pricing.json`);
  return price;
}

export interface LlmCostBreakdown {
  inputUsd: number;
  outputUsd: number;
  webSearchUsd: number;
  totalUsd: number;
}

export function llmCost(pricing: PricingConfig, model: string, usage: LlmUsage): LlmCostBreakdown {
  const price = modelPrice(pricing, model);
  const inputUsd = (usage.inputTokens / 1_000_000) * price.inputPerMTok;
  const outputUsd = (usage.outputTokens / 1_000_000) * price.outputPerMTok;
  const webSearchUsd = (usage.webSearchRequests / 1000) * pricing.anthropic.webSearchPer1000;
  return { inputUsd, outputUsd, webSearchUsd, totalUsd: inputUsd + outputUsd + webSearchUsd };
}

/** Upper-bound estimate used by the budget guard before a call is made. */
export function estimateLlmCostUsd(
  pricing: PricingConfig,
  model: string,
  estimate: { inputTokens: number; maxOutputTokens: number; webSearches: number },
): number {
  return llmCost(pricing, model, {
    inputTokens: estimate.inputTokens,
    outputTokens: estimate.maxOutputTokens,
    webSearchRequests: estimate.webSearches,
    webFetchRequests: 0,
  }).totalUsd;
}

/** Rough token count for budgeting (about four characters per token). */
export function approxTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
