import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadPricing, priceLlmUsage, sumUsd } from '@tbbe/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AnthropicProvider,
  createProviders,
  FixtureMissingError,
  FixtureStore,
  MockLlmProvider,
  redactSecrets,
  SecEdgarProvider,
  YouTubeDataApiProvider,
} from '../src/index';

const base = {
  ANTHROPIC_API_KEY: undefined,
  YOUTUBE_API_KEY: undefined,
  SEC_USER_AGENT: undefined,
};

describe('provider factory', () => {
  it('uses mocks by default', () => {
    const providers = createProviders({ ...base, PROVIDERS: 'mock' });
    expect(providers.llm).toBeInstanceOf(MockLlmProvider);
    expect(providers.youtube.name).toBe('mock-youtube');
    expect(providers.edgar.name).toBe('mock-edgar');
  });

  it('live mode builds the live adapters (constructed only: tests never call live APIs)', () => {
    const providers = createProviders({
      PROVIDERS: 'live',
      ANTHROPIC_API_KEY: 'k',
      YOUTUBE_API_KEY: 'k',
      SEC_USER_AGENT: 'TBBE a@b.co',
    });
    expect(providers.llm).toBeInstanceOf(AnthropicProvider);
    expect(providers.youtube).toBeInstanceOf(YouTubeDataApiProvider);
    expect(providers.edgar).toBeInstanceOf(SecEdgarProvider);
  });

  it('in replay mode a live adapter answers only from fixtures, never the network', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tbbe-replay-'));
    try {
      const providers = createProviders({
        PROVIDERS: 'live',
        ANTHROPIC_API_KEY: 'k',
        YOUTUBE_API_KEY: 'k',
        SEC_USER_AGENT: 'TBBE a@b.co',
        FIXTURES: 'replay',
        FIXTURES_DIR: dir,
      });
      await expect(
        providers.llm.complete([{ role: 'user', content: 'hi' }], {
          model: 'claude-haiku-5-5',
          maxTokens: 10,
          purpose: 'x',
        }),
      ).rejects.toBeInstanceOf(FixtureMissingError);
      await expect(providers.edgar.tickerToCik('NFLX')).rejects.toBeInstanceOf(FixtureMissingError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('mock LLM', () => {
  it('answers the selftest with realistic usage that prices like the real API', async () => {
    const { llm } = createProviders({ ...base, PROVIDERS: 'mock' });
    const result = await llm.completeJson(
      z.object({ greeting: z.string() }),
      [{ role: 'user', content: 'hi' }],
      { model: 'claude-sonnet-5-5', maxTokens: 2000, purpose: 'selftest.a' },
    );
    expect(result.data.greeting).toMatch(/selftest/);
    expect(result.usage).toEqual({ inputTokens: 1200, outputTokens: 300 });
    const usd = sumUsd(priceLlmUsage(loadPricing(), llm.name, result.model, result.usage));
    expect(usd).toBeCloseTo(0.0054, 10);
  });

  it('fails clearly for a purpose with no handler, and validates JSON answers', async () => {
    const llm = new MockLlmProvider({ bad: () => ({ data: { n: 'x' } }) });
    await expect(
      llm.complete([], { model: 'm', maxTokens: 1, purpose: 'unknown' }),
    ).rejects.toThrow(/no handler/);
    await expect(
      llm.completeJson(z.object({ n: z.number() }), [], {
        model: 'm',
        maxTokens: 1,
        purpose: 'bad',
      }),
    ).rejects.toThrow();
  });
});

describe('mock YouTube and EDGAR', () => {
  const { youtube, edgar } = createProviders({ ...base, PROVIDERS: 'mock' });

  it('YouTube is deterministic and reports quota by bucket', async () => {
    const a = await youtube.searchVideos('netflix dvd', { maxResults: 15 });
    const b = await youtube.searchVideos('netflix dvd', { maxResults: 15 });
    expect(a).toEqual(b);
    expect(a.data).toHaveLength(15);
    expect(a.quota).toEqual({ bucket: 'search', amount: 1 });
    expect((await youtube.getVideoStats(['v1'])).quota).toEqual({ bucket: 'units', amount: 1 });
  });

  it('EDGAR knows one fictional company and 404s on the rest', async () => {
    const cik = await edgar.tickerToCik('acme');
    expect(cik).toBe('0000000001');
    expect((await edgar.getSubmissions(cik!)).filings[0]?.form).toBe('10-K');
    expect(await edgar.tickerToCik('NOPE')).toBeNull();
    await expect(edgar.getCompanyFacts('9999999999')).rejects.toMatchObject({ status: 404 });
  });
});

describe('fixture store', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tbbe-fixtures-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('records once, then replays without calling live', async () => {
    let liveCalls = 0;
    const live = async () => {
      liveCalls++;
      return { answer: 42, headers: { authorization: 'Bearer secret-token' } };
    };
    const request = { q: 'x', apiKey: 'sk-live-123' };
    const recorded = await new FixtureStore(dir, 'record').run('llm', 'messages', request, live);
    expect(recorded.answer).toBe(42);
    const replayed = await new FixtureStore(dir, 'replay').run('llm', 'messages', request, live);
    expect(replayed).toMatchObject({ answer: 42 });
    expect(liveCalls).toBe(1);
    const [file] = await readdir(path.join(dir, 'llm'));
    const text = await readFile(path.join(dir, 'llm', file!), 'utf8');
    expect(text).not.toContain('sk-live-123');
    expect(text).not.toContain('secret-token');
  });

  it('never falls back to a live call when a fixture is missing', async () => {
    let liveCalls = 0;
    await expect(
      new FixtureStore(dir, 'replay').run('llm', 'messages', { q: 'new' }, async () => liveCalls++),
    ).rejects.toBeInstanceOf(FixtureMissingError);
    expect(liveCalls).toBe(0);
  });

  it('redacts known secret values anywhere in a string', () => {
    expect(redactSecrets({ url: 'https://x?key=abcdef123' }, ['abcdef123'])).toEqual({
      url: 'https://x?key=[redacted]',
    });
  });
});
