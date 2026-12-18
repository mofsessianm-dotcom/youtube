import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isRetryable, QuotaExhaustedError, TokenBucket } from '@tbbe/core';
import { describe, expect, it } from 'vitest';
import { filingDocumentUrl, filingHtmlToText, padCik, SecEdgarProvider } from '../src/live/edgar';
import { parseIsoDuration, YOUTUBE_API_BASE, YouTubeDataApiProvider } from '../src/live/youtube';

type Call = { url: string; headers: Record<string, string> };

function fakeFetch(routes: (url: string) => { status?: number; body: unknown }) {
  const calls: Call[] = [];
  const impl = async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const { status = 200, body } = routes(url);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  return { impl, calls };
}

describe('YouTube Data API adapter', () => {
  it('searches videos with the key and reports one search.list call of quota', async () => {
    const { impl, calls } = fakeFetch(() => ({
      body: {
        items: [
          {
            id: { videoId: 'v1' },
            snippet: {
              title: 'Netflix vs Blockbuster',
              channelId: 'c1',
              channelTitle: 'Docs',
              publishedAt: '2024-01-01T00:00:00Z',
            },
          },
          {
            id: { channelId: 'not-a-video' },
            snippet: { title: 'x', channelId: 'c2', publishedAt: '2024-01-01T00:00:00Z' },
          },
        ],
      },
    }));
    const yt = new YouTubeDataApiProvider({ apiKey: 'yt-key', fetch: impl });
    const result = await yt.searchVideos('netflix blockbuster', { maxResults: 15 });
    expect(result.quota).toEqual({ bucket: 'search', amount: 1 });
    expect(result.data).toEqual([
      {
        videoId: 'v1',
        title: 'Netflix vs Blockbuster',
        channelId: 'c1',
        channelTitle: 'Docs',
        publishedAt: '2024-01-01T00:00:00Z',
      },
    ]);
    const url = new URL(calls[0]!.url);
    expect(`${url.origin}${url.pathname}`).toBe(`${YOUTUBE_API_BASE}/search`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      part: 'snippet',
      type: 'video',
      q: 'netflix blockbuster',
      maxResults: '15',
      key: 'yt-key',
    });
  });

  it('batches video stats 50 ids per call, one unit each', async () => {
    const { impl, calls } = fakeFetch((url) => {
      const ids = new URL(url).searchParams.get('id')!.split(',');
      return {
        body: {
          items: ids.map((id) => ({
            id,
            snippet: { title: id, channelId: 'c', publishedAt: '2024-01-01T00:00:00Z' },
            statistics: { viewCount: '1234' },
            contentDetails: { duration: 'PT12M3S' },
          })),
        },
      };
    });
    const yt = new YouTubeDataApiProvider({ apiKey: 'k', fetch: impl });
    const ids = Array.from({ length: 60 }, (_, i) => `v${i}`);
    const result = await yt.getVideoStats(ids);
    expect(calls).toHaveLength(2);
    expect(result.quota).toEqual({ bucket: 'units', amount: 2 });
    expect(result.data[0]).toMatchObject({ viewCount: 1234, durationSeconds: 723 });
  });

  it('turns a quotaExceeded 403 into a non-retryable QuotaExhaustedError, and 5xx into retryable', async () => {
    const quota = fakeFetch(() => ({
      status: 403,
      body: { error: { code: 403, message: 'quota', errors: [{ reason: 'quotaExceeded' }] } },
    }));
    const yt = new YouTubeDataApiProvider({ apiKey: 'k', fetch: quota.impl });
    const error = await yt.getChannelStats(['c1']).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QuotaExhaustedError);
    expect(isRetryable(error)).toBe(false);

    const down = fakeFetch(() => ({ status: 503, body: 'unavailable' }));
    const flaky = new YouTubeDataApiProvider({ apiKey: 'k', fetch: down.impl });
    expect(isRetryable(await flaky.getChannelStats(['c1']).catch((e: unknown) => e))).toBe(true);
  });

  it('parses ISO 8601 durations', () => {
    expect(parseIsoDuration('PT1H2M3S')).toBe(3723);
    expect(parseIsoDuration('PT45S')).toBe(45);
    expect(parseIsoDuration('P1DT1S')).toBe(86401);
    expect(parseIsoDuration(undefined)).toBeNull();
  });
});

const fixture = (name: string) =>
  readFileSync(path.join(import.meta.dirname, 'fixtures/edgar', name), 'utf8');

describe('SEC EDGAR adapter (real response shapes from data.sec.gov)', () => {
  const userAgent = 'TBBE research test@example.com';
  const routes = (url: string) => {
    if (url.endsWith('/files/company_tickers.json'))
      return { body: fixture('company_tickers.json') };
    if (url.includes('/submissions/CIK0001065280.json'))
      return { body: fixture('submissions-CIK0001065280.json') };
    if (url.includes('/companyfacts/CIK0001065280.json'))
      return { body: fixture('companyfacts-CIK0001065280.json') };
    if (url.includes('/Archives/edgar/data/1065280/')) {
      return {
        body: '<html><body><h2>Item 1A. Risk Factors</h2><p>We face&nbsp;intense competition.</p><table><tr><td>2024</td><td>39,000</td></tr></table></body></html>',
      };
    }
    return { status: 404, body: 'not found' };
  };

  it('pads CIKs and builds Archives URLs as SEC documents them', () => {
    expect(padCik(1065280)).toBe('0001065280');
    expect(filingDocumentUrl('0001065280', '0001065280-26-000034', 'nflx-20251231.htm')).toBe(
      'https://www.sec.gov/Archives/edgar/data/1065280/000106528026000034/nflx-20251231.htm',
    );
  });

  it('sends the declared User-Agent on every request', async () => {
    const { impl, calls } = fakeFetch(routes);
    const edgar = new SecEdgarProvider({
      userAgent,
      fetch: impl,
      limiter: new TokenBucket(1000, 10),
    });
    expect(await edgar.tickerToCik('nflx')).toBe('0001065280');
    await edgar.getSubmissions('1065280');
    expect(calls.every((c) => c.headers['User-Agent'] === userAgent)).toBe(true);
  });

  it('maps the columnar recent filings and finds the latest 10-K', async () => {
    const { impl } = fakeFetch(routes);
    const edgar = new SecEdgarProvider({
      userAgent,
      fetch: impl,
      limiter: new TokenBucket(1000, 10),
    });
    const subs = await edgar.getSubmissions('0001065280');
    expect(subs).toMatchObject({ cik: '0001065280', name: 'NETFLIX INC', tickers: ['NFLX'] });
    const tenK = subs.filings.find((f) => f.form === '10-K');
    expect(tenK).toMatchObject({
      accessionNumber: '0001065280-26-000034',
      filingDate: '2026-01-23',
      reportDate: '2025-12-31',
      primaryDocument: 'nflx-20251231.htm',
    });
  });

  it('maps XBRL company facts with units and accession numbers', async () => {
    const { impl } = fakeFetch(routes);
    const edgar = new SecEdgarProvider({
      userAgent,
      fetch: impl,
      limiter: new TokenBucket(1000, 10),
    });
    const facts = await edgar.getCompanyFacts('1065280');
    const revenues = facts.facts['us-gaap']?.Revenues;
    expect(revenues?.label).toBeTruthy();
    const last = revenues!.units.USD!.at(-1)!;
    expect(last).toMatchObject({
      val: 12874176000,
      form: '10-Q',
      accn: '0001065280-26-000291',
      fy: 2026,
    });
  });

  it('searches companies by conformed name, ignoring suffixes like Inc', async () => {
    const { impl } = fakeFetch(routes);
    const edgar = new SecEdgarProvider({
      userAgent,
      fetch: impl,
      limiter: new TokenBucket(1000, 10),
    });
    expect((await edgar.searchCompanies('Netflix'))[0]).toEqual({
      cik: '0001065280',
      ticker: 'NFLX',
      title: 'NETFLIX INC',
    });
    expect(await edgar.searchCompanies('Nonexistent Widgets')).toEqual([]);
  });

  it('converts filing HTML to plain text with tables kept', async () => {
    const { impl } = fakeFetch(routes);
    const edgar = new SecEdgarProvider({
      userAgent,
      fetch: impl,
      limiter: new TokenBucket(1000, 10),
    });
    const filing = await edgar.getFilingText(
      '0001065280',
      '0001065280-26-000034',
      'nflx-20251231.htm',
    );
    expect(filing.url).toContain('/Archives/edgar/data/1065280/000106528026000034/');
    expect(filing.text).toContain('ITEM 1A. RISK FACTORS');
    expect(filing.text).toContain('We face intense competition.');
    expect(filing.text).toMatch(/2024\s+39,000/);
    expect(filingHtmlToText('<p>a</p>\n\n\n\n<p>b</p>')).toBe('a\n\nb');
  });

  it('explains a 403 as SEC wanting a declared User-Agent', async () => {
    const { impl } = fakeFetch(() => ({ status: 403, body: 'Undeclared Automated Tool' }));
    const edgar = new SecEdgarProvider({
      userAgent: 'x',
      fetch: impl,
      limiter: new TokenBucket(1000, 10),
    });
    await expect(edgar.getSubmissions('1')).rejects.toThrow(/declared User-Agent/);
  });

  it('stays under the rate limit', async () => {
    const { impl } = fakeFetch(routes);
    const edgar = new SecEdgarProvider({ userAgent, fetch: impl, limiter: new TokenBucket(20, 1) });
    const start = Date.now();
    await Promise.all([1, 2, 3, 4, 5].map(() => edgar.getSubmissions('1065280')));
    expect(Date.now() - start).toBeGreaterThanOrEqual(180); // 5 requests at 20/s
  });
});

describe('facts snapshot from the real Netflix company facts', () => {
  it('turns real XBRL data into quotable annual lines', async () => {
    const { buildFactsSnapshot } = await import('@tbbe/core');
    const routes = (url: string) => ({
      body: url.includes('companyfacts') ? fixture('companyfacts-CIK0001065280.json') : '{}',
    });
    const { impl } = fakeFetch(routes);
    const edgar = new SecEdgarProvider({
      userAgent: 'x a@b.co',
      fetch: impl,
      limiter: new TokenBucket(1000, 10),
    });
    const snap = buildFactsSnapshot(await edgar.getCompanyFacts('1065280'), 12);
    expect(snap.lines.length).toBeGreaterThan(0);
    expect(
      snap.lines.every((l) => /fiscal year ended \d{4}-\d{2}-\d{2}: [\d,]+ USD/.test(l.text)),
    ).toBe(true);
    expect(snap.lines.every((l) => / 10-K filed /.test(l.text))).toBe(true);
  });
});
