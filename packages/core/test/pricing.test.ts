import { describe, expect, it } from 'vitest';
import { estimateLlmCall } from '../src/budget/budgeted';
import { loadBrandKit } from '../src/config/brand-kit';
import {
  dearestModel,
  estimateLlmCostUsd,
  loadPricing,
  priceLlmAttempts,
  priceLlmUsage,
  sumUsd,
} from '../src/config/pricing';
import { PricingError } from '../src/errors';

const pricing = loadPricing();

describe('config/pricing.json', () => {
  it('loads with the source URL and date checked', () => {
    expect(pricing.sourceUrl).toBe('https://platform.claude.com/docs/en/about-claude/pricing');
    expect(pricing.checkedAt).toMatch(/^2026-12-\d{2}$/);
  });

  it('holds the brief prices per million tokens', () => {
    expect(pricing.llm['claude-opus-5-5']?.tiers[0]).toMatchObject({
      inputPerMTok: 4,
      outputPerMTok: 20,
    });
    expect(pricing.llm['claude-sonnet-5-5']?.tiers[0]).toMatchObject({
      inputPerMTok: 2,
      outputPerMTok: 10,
    });
    expect(pricing.llm['claude-haiku-5-5']?.tiers[0]).toMatchObject({
      maxPromptTokens: 100_000,
      inputPerMTok: 0.1,
      outputPerMTok: 0.5,
    });
    expect(pricing.tools.web_search.usdPer1000Requests).toBe(10);
  });
});

describe('cost from usage', () => {
  it('prices tokens and web searches', () => {
    const lines = priceLlmUsage(pricing, 'anthropic', 'claude-sonnet-5-5', {
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      webSearchRequests: 3,
    });
    expect(lines.map((l) => [l.unit, l.quantity, l.usd])).toEqual([
      ['input_tokens', 1_000_000, 2],
      ['output_tokens', 100_000, 1],
      ['web_search_requests', 3, 0.03],
    ]);
    expect(sumUsd(lines)).toBeCloseTo(3.03, 10);
  });

  it('switches Haiku to the long-prompt tier above 100,000 prompt tokens', () => {
    const small = priceLlmUsage(pricing, 'p', 'claude-haiku-5-5', {
      inputTokens: 100_000,
      outputTokens: 0,
    });
    const large = priceLlmUsage(pricing, 'p', 'claude-haiku-5-5', {
      inputTokens: 100_001,
      outputTokens: 0,
    });
    expect(small[0]?.usd).toBeCloseTo(0.01, 10);
    expect(large[0]?.usd).toBeCloseTo(0.0500005, 10);
  });

  it('refuses to guess prices it does not have', () => {
    expect(() => priceLlmUsage(pricing, 'p', 'gpt-9', { inputTokens: 1, outputTokens: 1 })).toThrow(
      PricingError,
    );
  });

  it('prices cache reads and both cache-write durations from the configured rates', () => {
    const lines = priceLlmUsage(pricing, 'p', 'claude-opus-5-5', {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 1_000_000,
      cacheCreationInputTokens: 1_000_000,
      cacheCreation1hInputTokens: 1_000_000,
    });
    expect(lines.map((l) => [l.unit, l.usd])).toEqual([
      ['cache_read_input_tokens', 0.2],
      ['cache_creation_input_tokens', 5],
      ['cache_creation_1h_input_tokens', 8],
    ]);
  });

  it('prices each fallback attempt at the rates of the model that ran it', () => {
    const lines = priceLlmAttempts(pricing, 'anthropic', [
      { model: 'claude-opus-5-5', usage: { inputTokens: 1_000_000, outputTokens: 0 } },
      { model: 'claude-opus-4-8', usage: { inputTokens: 1_000_000, outputTokens: 0 } },
    ]);
    expect(lines.map((l) => [l.model, l.usd])).toEqual([
      ['claude-opus-5-5', 4],
      ['claude-opus-4-8', 5],
    ]);
  });

  it('prices an unknown fallback model at the dearest configured rate and reports it', () => {
    const seen: string[] = [];
    const lines = priceLlmAttempts(
      pricing,
      'anthropic',
      [{ model: 'claude-future-9', usage: { inputTokens: 1_000_000, outputTokens: 0 } }],
      (model, pricedAs) => seen.push(`${model}->${pricedAs}`),
    );
    expect(dearestModel(pricing)).toBe('claude-opus-5');
    expect(seen).toEqual(['claude-future-9->claude-opus-5']);
    expect(lines[0]).toMatchObject({
      model: 'claude-future-9',
      usd: 5,
      unit: 'input_tokens@claude-opus-5',
    });
  });

  it('estimates the worst case: prompt, full max_tokens, every allowed search', () => {
    expect(
      estimateLlmCostUsd(pricing, 'claude-opus-5-5', {
        promptTokens: 10_000,
        maxOutputTokens: 4_000,
        maxWebSearches: 5,
      }),
    ).toBeCloseTo(0.05 + 0.1 + 0.05, 10); // at Opus 4.8 / Opus 5 rates, its dearest fallbacks
  });

  it('estimates the selftest call at about two cents (over a $0.01 cap)', () => {
    const usd = estimateLlmCall(
      pricing,
      [{ role: 'user', content: 'Reply with a one-line greeting for the pipeline selftest.' }],
      { model: 'claude-sonnet-5-5', maxTokens: 2_000, purpose: 'selftest.a' },
    );
    expect(usd).toBeGreaterThan(0.02);
    expect(usd).toBeLessThan(0.021);
  });
});

describe('brand/brand-kit.json', () => {
  it('validates, with AI images off by default', () => {
    const kit = loadBrandKit();
    expect(kit.channelName).toBe('The Business Behind Everything');
    expect(kit.imageStyle.aiImagesEnabled).toBe(false);
  });
});
