import { describe, expect, it } from 'vitest';
import { loadEngineConfig } from '../src/config/m1';
import { classifySource } from '../src/research/tiers';
import { contentTokens, normaliseCompany, overlap } from '../src/topics/names';
import {
  demandScore,
  edgarSourceabilityScore,
  gapScore,
  isAnnualReport,
  outlierRatio,
  type ScoredVideo,
  totalScore,
  webSourceabilityScore,
} from '../src/topics/scoring';
import { mapLimit, median, readInput, slugify, withInput } from '../src/util';

const config = loadEngineConfig();

const video = (over: Partial<ScoredVideo>): ScoredVideo => ({
  videoId: 'v',
  title: 't',
  channelId: 'c',
  channelTitle: 'C',
  publishedAt: '2020-01-01T00:00:00Z',
  views: 100_000,
  channelMedianViews: 50_000,
  outlierRatio: 2,
  relevant: true,
  ...over,
});

describe('names', () => {
  it('normalises company names', () => {
    expect(normaliseCompany('Blockbuster, Inc.')).toBe('blockbuster');
    expect(normaliseCompany('The Coca-Cola Company')).toBe('coca cola');
    expect(normaliseCompany('AT&T Corp')).toBe('at and t');
  });
  it('measures angle overlap on content words', () => {
    expect(contentTokens('Passing on buying Netflix')).toEqual(new Set(['pass', 'buy', 'netflix']));
    expect(
      overlap('passed on buying Netflix', 'Passing on buying Netflix in 2000'),
    ).toBeGreaterThan(0.6);
    expect(overlap('late-fee revenue', 'passing on Netflix')).toBe(0);
  });
});

describe('scoring', () => {
  it('computes outlier ratios against the channel median', () => {
    expect(outlierRatio(300_000, 100_000)).toBe(3);
    expect(outlierRatio(1, null)).toBeNull();
    expect(outlierRatio(1, 0)).toBeNull();
  });

  it('scores demand on a log scale from the median ratio of the top relevant videos', () => {
    const cfg = config.scoring.demand; // ratio 1 -> 4, +2 per doubling
    expect(demandScore([video({ outlierRatio: 1 })], cfg).score).toBe(4);
    expect(demandScore([video({ outlierRatio: 4 })], cfg).score).toBe(8);
    expect(demandScore([video({ outlierRatio: 64 })], cfg).score).toBe(10);
    const mixed = [1, 2, 4, 8, 16, 32].map((r, i) => video({ videoId: `v${i}`, outlierRatio: r }));
    const result = demandScore(mixed, cfg);
    expect(result.counted).toHaveLength(5); // top 5 only
    expect(result.medianRatio).toBe(4);
  });

  it('ignores irrelevant videos and those under the views floor', () => {
    const cfg = config.scoring.demand;
    const result = demandScore(
      [video({ relevant: false, outlierRatio: 50 }), video({ views: 500, outlierRatio: 50 })],
      cfg,
    );
    expect(result).toMatchObject({ score: 0, medianRatio: null });
  });

  it('penalises strong recent coverage but not old coverage', () => {
    const now = new Date('2026-12-18T00:00:00Z');
    const cfg = config.scoring.gap;
    const recentStrong = video({ outlierRatio: 3.5, publishedAt: '2026-06-01T00:00:00Z' });
    const oldStrong = video({ outlierRatio: 9, publishedAt: '2023-01-01T00:00:00Z' });
    const recentWeak = video({ outlierRatio: 1.2, publishedAt: '2026-10-01T00:00:00Z' });
    expect(gapScore([oldStrong, recentWeak], cfg, now).score).toBe(10);
    expect(gapScore([recentStrong, oldStrong], cfg, now).score).toBe(6);
    expect(gapScore([recentStrong, recentStrong, recentStrong], cfg, now).score).toBe(0);
  });

  it('scores sourceability from EDGAR annual reports or found sources', () => {
    const s = config.scoring.sourceability;
    expect(isAnnualReport('10-K')).toBe(true);
    expect(isAnnualReport('8-K')).toBe(false);
    expect(edgarSourceabilityScore(0, s.edgar)).toBe(6);
    expect(edgarSourceabilityScore(5, s.edgar)).toBe(10);
    expect(edgarSourceabilityScore(20, s.edgar)).toBe(10);
    expect(webSourceabilityScore(1, 2, s.web)).toBe(6);
    expect(webSourceabilityScore(5, 5, s.web)).toBe(10);
  });

  it('weights the five measures with the brief weights', () => {
    expect(
      totalScore(
        { demand: 10, gap: 10, sourceability: 10, story: 10, evergreen: 10 },
        config.scoring.weights,
      ),
    ).toBe(10);
    expect(
      totalScore(
        { demand: 10, gap: 0, sourceability: 0, story: 0, evergreen: 0 },
        config.scoring.weights,
      ),
    ).toBe(3.5);
  });
});

describe('source tiers', () => {
  const c = (url: string, domains: string[] = []) => classifySource(url, config.sources, domains);
  it('puts filings, courts, official data and the company itself in tier 1', () => {
    expect(c('https://www.sec.gov/Archives/edgar/data/1/x.htm')).toMatchObject({
      tier: 1,
      kind: 'sec_filing',
    });
    expect(c('https://www.courtlistener.com/opinion/1/')).toMatchObject({
      tier: 1,
      kind: 'court_record',
    });
    expect(c('https://www.bls.gov/cpi/')).toMatchObject({ tier: 1, kind: 'official_data' });
    expect(c('https://data.ca.gov/x')).toMatchObject({ tier: 1, kind: 'official_data' });
    expect(c('https://ir.netflix.net/news', ['netflix.net'])).toMatchObject({
      tier: 1,
      kind: 'company_statement',
    });
  });
  it('puts established news and trade press in tier 2, the rest in tier 3', () => {
    expect(c('https://www.reuters.com/business/x')).toMatchObject({
      tier: 2,
      kind: 'news',
      publisher: 'reuters.com',
    });
    expect(c('https://techcrunch.com/2020/x')).toMatchObject({ tier: 2, kind: 'trade_press' });
    expect(c('https://someblog.example.com/post')).toMatchObject({ tier: 3, kind: 'other' });
  });
  it('flags Wikipedia as never-cite', () => {
    expect(c('https://en.wikipedia.org/wiki/Netflix').neverCite).toBe(true);
    expect(c('https://www.reuters.com/x').neverCite).toBe(false);
  });
});

describe('util', () => {
  it('maps with a concurrency limit, keeping order', async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50, 60]);
    expect(peak).toBe(2);
  });
  it('medians, slugs and prompt inputs', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
    expect(slugify('Blockbuster: Passing on Netflix (2000)!')).toBe(
      'blockbuster-passing-on-netflix-2000',
    );
    expect(readInput(withInput('Do this.', { a: 1 }))).toEqual({ a: 1 });
  });
});
