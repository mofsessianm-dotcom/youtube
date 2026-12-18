import { describe, expect, it, vi } from 'vitest';
import { meteredYouTube, budgetedLlm } from '../src/budget/budgeted';
import type { BudgetGuard } from '../src/budget/guard';
import { loadPricing } from '../src/config/pricing';
import { attachBilledResult, QuotaExhaustedError, RefusalError } from '../src/errors';
import { createLogger } from '../src/logger';
import type { LlmProvider, YouTubeProvider } from '../src/providers/types';
import { TokenBucket } from '../src/rate-limit';
import { startOfDayInZone } from '../src/time';

const pricing = loadPricing();
const logger = createLogger({ level: 'silent' });

describe('startOfDayInZone', () => {
  it('finds local midnight in Pacific Time, winter and summer', () => {
    // 2026-12-18 10:00 UTC is 02:00 PST: midnight PST is 08:00 UTC.
    expect(
      startOfDayInZone(new Date('2026-12-18T10:00:00Z'), 'America/Los_Angeles').toISOString(),
    ).toBe('2026-12-18T08:00:00.000Z');
    // 2026-07-01 05:00 UTC is still June 30 in PDT (UTC-7): midnight was June 30 07:00 UTC.
    expect(
      startOfDayInZone(new Date('2026-07-01T05:00:00Z'), 'America/Los_Angeles').toISOString(),
    ).toBe('2026-06-30T07:00:00.000Z');
  });
});

describe('TokenBucket', () => {
  it('spaces calls to the configured rate', async () => {
    const bucket = new TokenBucket(50, 1);
    const start = Date.now();
    for (let i = 0; i < 6; i++) await bucket.take();
    expect(Date.now() - start).toBeGreaterThanOrEqual(90); // 5 waits of ~20 ms
  });
});

function fakeGuard(usedByUnit: Record<string, number>) {
  return {
    charge: vi.fn().mockResolvedValue({ id: 'h', episodeId: 'e', stageRunId: 'r', usd: 0 }),
    record: vi.fn(),
    release: vi.fn(),
    unitTotalSince: vi.fn(async (unit: string) => usedByUnit[unit] ?? 0),
  } as unknown as BudgetGuard & {
    record: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
  };
}

const youtube: YouTubeProvider = {
  name: 'mock-youtube',
  searchVideos: vi.fn(async () => ({ data: [], quota: { bucket: 'search' as const, amount: 1 } })),
  getVideoStats: vi.fn(async () => ({ data: [], quota: { bucket: 'units' as const, amount: 1 } })),
  getChannelStats: vi.fn(async () => ({
    data: [],
    quota: { bucket: 'units' as const, amount: 1 },
  })),
  listChannelUploads: vi.fn(async () => ({
    data: [],
    quota: { bucket: 'units' as const, amount: 1 },
  })),
};

describe('YouTube daily quota guard', () => {
  it('refuses the 101st search.list call of the day before calling the API', async () => {
    const guard = fakeGuard({ youtube_search_calls: 100 });
    const yt = meteredYouTube(youtube, { guard, pricing, episodeId: 'e', stageRunId: 'r', logger });
    await expect(yt.searchVideos('x', { maxResults: 15 })).rejects.toBeInstanceOf(
      QuotaExhaustedError,
    );
    expect(youtube.searchVideos).not.toHaveBeenCalled();
  });

  it('counts units per 50 ids against the 10,000-unit pool', async () => {
    const guard = fakeGuard({ youtube_quota_units: 9_999 });
    const yt = meteredYouTube(youtube, { guard, pricing, episodeId: 'e', stageRunId: 'r', logger });
    await expect(yt.getVideoStats(Array.from({ length: 51 }, (_, i) => `v${i}`))).rejects.toThrow(
      /9999 of 10000 units/,
    );
    await expect(yt.getVideoStats(['v1'])).resolves.toBeDefined();
    expect(guard.record).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({ unit: 'youtube_quota_units', quantity: 1, usd: 0 }),
    ]);
  });
});

describe('billing a failed call', () => {
  it('records the cost of a refusal that was billed, instead of releasing the hold', async () => {
    const guard = fakeGuard({});
    const inner = {
      name: 'anthropic',
      complete: vi.fn().mockRejectedValue(
        attachBilledResult(new RefusalError('declined', 'cyber'), {
          text: '',
          model: 'claude-sonnet-5-5',
          stopReason: 'refusal',
          usage: { inputTokens: 1000, outputTokens: 100 },
        }),
      ),
      completeJson: vi.fn(),
    } as unknown as LlmProvider;
    const llm = budgetedLlm(inner, { guard, pricing, episodeId: 'e', stageRunId: 'r', logger });
    await expect(
      llm.complete([{ role: 'user', content: 'x' }], {
        model: 'claude-sonnet-5-5',
        maxTokens: 500,
        purpose: 't',
      }),
    ).rejects.toBeInstanceOf(RefusalError);
    expect(guard.release).not.toHaveBeenCalled();
    expect(guard.record).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({ unit: 'input_tokens', quantity: 1000 }),
      expect.objectContaining({ unit: 'output_tokens', quantity: 100 }),
    ]);
  });
});
