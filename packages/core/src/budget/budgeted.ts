import type { z } from 'zod';
import {
  approxTokens,
  type CostLine,
  estimateLlmCostUsd,
  type Pricing,
  priceLlmAttempts,
  sumUsd,
} from '../config/pricing';
import { QuotaExhaustedError, billedResultOf } from '../errors';
import type { Logger } from '../logger';
import { startOfDayInZone } from '../time';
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
  /** The run being charged; null for calls outside a stage (`pnpm live:smoke`). */
  stageRunId: string | null;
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
    // A call can fail after being billed (a refusal after output): record what it cost.
    const billed = billedResultOf(error) as R | undefined;
    if (billed !== undefined) await scope.guard.record(hold, price(billed));
    else await scope.guard.release(hold);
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

export const YOUTUBE_UNITS = {
  search: 'youtube_search_calls',
  units: 'youtube_quota_units',
} as const;

/**
 * Checks today's YouTube quota (since midnight Pacific, across all episodes) before a call.
 * search.list has its own daily bucket of calls; list calls draw units from the daily pool.
 */
async function checkYouTubeQuota(scope: BudgetScope, bucket: 'search' | 'units', needed: number) {
  const { youtube } = scope.pricing;
  const since = startOfDayInZone(new Date(), youtube.resetTimeZone);
  const unit = YOUTUBE_UNITS[bucket];
  const used = await scope.guard.unitTotalSince(unit, since);
  const limit = bucket === 'search' ? youtube.dailySearchCalls : youtube.dailyUnitQuota;
  if (used + needed > limit) {
    throw new QuotaExhaustedError(
      `YouTube daily quota used up: ${used} of ${limit} ${bucket === 'search' ? 'search.list calls' : 'units'} today. It resets at midnight ${youtube.resetTimeZone}; resume the episode after that.`,
    );
  }
}

/**
 * Records YouTube quota use as $0 cost lines so it shows in the ledger, and refuses a call that
 * would go over today's quota.
 */
export function meteredYouTube(inner: YouTubeProvider, scope: BudgetScope): YouTubeProvider {
  const price = <T>(result: WithQuota<T>): CostLine[] => [
    {
      provider: inner.name,
      model: null,
      unit: YOUTUBE_UNITS[result.quota.bucket],
      quantity: result.quota.amount,
      usd:
        result.quota.bucket === 'units'
          ? result.quota.amount * scope.pricing.youtube.usdPerUnit
          : 0,
    },
  ];
  const wrap =
    <A extends unknown[], T>(
      method: string,
      bucket: 'search' | 'units',
      fn: (...args: A) => Promise<WithQuota<T>>,
      needed: (...args: NoInfer<A>) => number,
    ) =>
    async (...args: A) => {
      await checkYouTubeQuota(scope, bucket, needed(...args));
      return guardedCall(scope, 0, `${inner.name} ${method}`, () => fn(...args), price);
    };
  const perFifty = (ids: string[]) => Math.max(1, Math.ceil(ids.length / 50));
  return {
    name: inner.name,
    searchVideos: wrap('search.list', 'search', inner.searchVideos.bind(inner), () => 1),
    getVideoStats: wrap('videos.list', 'units', inner.getVideoStats.bind(inner), perFifty),
    getChannelStats: wrap('channels.list', 'units', inner.getChannelStats.bind(inner), perFifty),
    listChannelUploads: wrap(
      'playlistItems.list',
      'units',
      inner.listChannelUploads.bind(inner),
      () => 1,
    ),
  };
}
