import type { z } from 'zod';
import {
  approxTokens,
  type CostLine,
  estimateLlmCostUsd,
  type Pricing,
  priceLlmAttempts,
  sumUsd,
} from '../config/pricing';
import type { Logger } from '../logger';
import type {
  LlmCallOptions,
  LlmMessage,
  LlmProvider,
  LlmResult,
  WithQuota,
  YouTubeProvider,
} from '../providers/types';
import type { BudgetGuard, BudgetHoldRef } from './guard';

/**
 * Estimate allowances for tokens the request text doesn't show: what each web search or fetch
 * adds to the prompt. Deliberately generous; calibrate from real usage in milestone 1.
 */
export const ESTIMATE_ALLOWANCES = {
  tokensPerWebSearch: 8_000,
  tokensPerWebFetch: 25_000,
};

export interface BudgetScope {
  guard: BudgetGuard;
  pricing: Pricing;
  episodeId: string;
  stageRunId: string;
  logger: Logger;
}

export function estimateLlmCall(
  pricing: Pricing,
  messages: LlmMessage[],
  options: LlmCallOptions,
): number {
  const text = (options.system ?? '') + messages.map((m) => m.content).join('\n');
  const searches = options.webSearch?.maxUses ?? 0;
  const fetches = options.webFetch?.maxUses ?? 0;
  const perFetch = options.webFetch?.maxContentTokens ?? ESTIMATE_ALLOWANCES.tokensPerWebFetch;
  const promptTokens =
    approxTokens(text) + searches * ESTIMATE_ALLOWANCES.tokensPerWebSearch + fetches * perFetch;
  return estimateLlmCostUsd(pricing, options.model, {
    promptTokens,
    maxOutputTokens: options.maxTokens,
    maxWebSearches: searches,
  });
}

async function guardedCall<R>(
  scope: BudgetScope,
  estimateUsd: number,
  description: string,
  call: () => Promise<R>,
  price: (result: R) => CostLine[],
): Promise<R> {
  const hold: BudgetHoldRef = await scope.guard.charge({
    episodeId: scope.episodeId,
    stageRunId: scope.stageRunId,
    estimateUsd,
    description,
  });
  let result: R;
  try {
    result = await call();
  } catch (error) {
    await scope.guard.release(hold);
    throw error;
  }
  const lines = price(result);
  await scope.guard.record(hold, lines);
  const actual = sumUsd(lines);
  if (actual > estimateUsd) {
    scope.logger.warn(
      { estimateUsd, actualUsd: actual, description },
      'actual cost exceeded estimate',
    );
  }
  return result;
}

/** Cost lines for a call: every attempt, at the rates of the model that ran it. */
export function priceLlmResult(
  pricing: Pricing,
  provider: string,
  result: LlmResult,
  logger?: Logger,
): CostLine[] {
  const attempts = result.attempts?.length
    ? result.attempts
    : [{ model: result.model, usage: result.usage }];
  return priceLlmAttempts(pricing, provider, attempts, (model, pricedAs) =>
    logger?.warn({ model, pricedAs }, 'model not in pricing.json: priced at the dearest rate'),
  );
}

/** An LlmProvider whose every call is charged, then recorded, against the episode's cap. */
export function budgetedLlm(inner: LlmProvider, scope: BudgetScope): LlmProvider {
  const price = (result: LlmResult) =>
    priceLlmResult(scope.pricing, inner.name, result, scope.logger);
  return {
    name: inner.name,
    complete(messages, options) {
      return guardedCall(
        scope,
        estimateLlmCall(scope.pricing, messages, options),
        `${inner.name} ${options.model} (${options.purpose})`,
        () => inner.complete(messages, options),
        price,
      );
    },
    completeJson<S extends z.ZodType>(schema: S, messages: LlmMessage[], options: LlmCallOptions) {
      return guardedCall(
        scope,
        estimateLlmCall(scope.pricing, messages, options),
        `${inner.name} ${options.model} (${options.purpose})`,
        () => inner.completeJson(schema, messages, options),
        price,
      );
    },
  };
}

/** Records YouTube quota use as $0 cost lines so it shows in the ledger and can be tracked. */
export function meteredYouTube(inner: YouTubeProvider, scope: BudgetScope): YouTubeProvider {
  const price = <T>(result: WithQuota<T>): CostLine[] => [
    {
      provider: inner.name,
      model: null,
      unit: result.quota.bucket === 'search' ? 'youtube_search_calls' : 'youtube_quota_units',
      quantity: result.quota.amount,
      usd:
        result.quota.bucket === 'units'
          ? result.quota.amount * scope.pricing.youtube.usdPerUnit
          : 0,
    },
  ];
  const wrap =
    <A extends unknown[], T>(method: string, fn: (...args: A) => Promise<WithQuota<T>>) =>
    (...args: A) =>
      guardedCall(scope, 0, `${inner.name} ${method}`, () => fn(...args), price);
  return {
    name: inner.name,
    searchVideos: wrap('search.list', inner.searchVideos.bind(inner)),
    getVideoStats: wrap('videos.list', inner.getVideoStats.bind(inner)),
    getChannelStats: wrap('channels.list', inner.getChannelStats.bind(inner)),
    listChannelUploads: wrap('playlistItems.list', inner.listChannelUploads.bind(inner)),
  };
}
