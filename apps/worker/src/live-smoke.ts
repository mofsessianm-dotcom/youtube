import {
  budgetedLlm,
  BudgetGuard,
  describeError,
  meteredYouTube,
  type BudgetScope,
} from '@tbbe/core';
import type { Orchestrator } from './orchestrator';

export interface SmokeResult {
  service: 'Claude' | 'YouTube' | 'EDGAR';
  ok: boolean;
  detail: string;
}

/**
 * One tiny call to each service (`pnpm live:smoke`). The Claude and YouTube calls go through
 * the budget guard and are recorded on a "live-smoke-*" episode capped at $0.05, so they show
 * in the ledger and count against the daily YouTube quota. A failing service doesn't stop the
 * others.
 */
export async function runLiveSmoke(
  orchestrator: Orchestrator,
  options: { videoId: string; ticker: string },
): Promise<{ episodeId: string; slug: string; spentUsd: number; results: SmokeResult[] }> {
  const { db, providers, config, logger } = orchestrator;
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  // A ledger row with no stages (so not through engine.createEpisode, which wants a pipeline).
  const episode = await db.episode.create({
    data: {
      slug: `live-smoke-${stamp}-${Math.random().toString(36).slice(2, 6)}`,
      workingTitle: 'Live smoke test: one tiny call per service',
      pipeline: 'smoke',
      costCapUsd: 0.05,
    },
  });
  const scope: BudgetScope = {
    guard: new BudgetGuard(db),
    pricing: config.pricing,
    episodeId: episode.id,
    stageRunId: null,
    logger,
  };
  const results: SmokeResult[] = [];
  const check = async (service: SmokeResult['service'], run: () => Promise<string>) => {
    try {
      results.push({ service, ok: true, detail: await run() });
    } catch (error) {
      results.push({ service, ok: false, detail: describeError(error) });
    }
  };

  await check('Claude', async () => {
    const model = config.models.purposes['topic.dedupe']!.model;
    const result = await budgetedLlm(providers.llm, scope).complete(
      [{ role: 'user', content: 'Reply with the single word OK.' }],
      // Haiku 5.5 thinks by default and thinking counts toward max_tokens: leave it room.
      { model, maxTokens: 1024, effort: 'low', purpose: 'live.smoke' },
    );
    return `${result.model} replied "${result.text.trim()}" (${result.usage.inputTokens} in, ${result.usage.outputTokens} out)`;
  });

  await check('YouTube', async () => {
    const { data } = await meteredYouTube(providers.youtube, scope).getVideoStats([
      options.videoId,
    ]);
    const video = data[0];
    if (!video) throw new Error(`videos.list returned no video for ${options.videoId}`);
    return `videos.list ok: ${video.viewCount.toLocaleString('en-US')} views on ${options.videoId} (1 quota unit)`;
  });

  await check('EDGAR', async () => {
    const cik = await providers.edgar.tickerToCik(options.ticker);
    if (!cik) throw new Error(`company_tickers.json has no ${options.ticker}`);
    const submissions = await providers.edgar.getSubmissions(cik);
    return `ticker list and submissions ok: ${options.ticker} is CIK ${cik} (${submissions.name}), ${submissions.filings.length} recent filings`;
  });

  await db.episode.update({ where: { id: episode.id }, data: { status: 'completed' } });
  const spent = await db.costEntry.aggregate({
    where: { episodeId: episode.id },
    _sum: { usd: true },
  });
  return {
    episodeId: episode.id,
    slug: episode.slug,
    spentUsd: spent._sum.usd?.toNumber() ?? 0,
    results,
  };
}
