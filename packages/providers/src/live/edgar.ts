// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- html-to-text ships no types; the reference keeps the declaration visible to every package that compiles this file
/// <reference path="../types/html-to-text.d.ts" />
import {
  type EdgarCompanyFacts,
  type EdgarCompanyMatch,
  type EdgarFilingText,
  type EdgarProvider,
  type EdgarSubmissions,
  RetryableError,
  TokenBucket,
} from '@tbbe/core';
import { convert } from 'html-to-text';
import { z } from 'zod';
import type { FixtureStore } from '../fixtures';
import { type FetchLike, HttpError, httpGet } from './http';

/**
 * Endpoints and rules from sec.gov (checked 2026-12-18):
 * - data.sec.gov/submissions/CIK##########.json and /api/xbrl/companyfacts/CIK##########.json,
 *   with the 10-digit zero-padded CIK; no API key.
 * - www.sec.gov/files/company_tickers.json maps ticker, CIK and conformed name.
 * - Filing documents: www.sec.gov/Archives/edgar/data/<CIK>/<accession without dashes>/<doc>.
 * - Fair access: at most 10 requests per second, and a declared User-Agent such as
 *   "Sample Company Name AdminContact@<sample company domain>.com".
 */
export const SEC_DATA_BASE = 'https://data.sec.gov';
export const SEC_WWW_BASE = 'https://www.sec.gov';
/** Under SEC's 10 requests/second limit, with headroom. */
const REQUESTS_PER_SECOND = 8;

export function padCik(cik: string | number): string {
  const digits = String(cik).replace(/\D/g, '');
  if (!digits || digits.length > 10) throw new Error(`Invalid CIK: ${cik}`);
  return digits.padStart(10, '0');
}

export function filingDocumentUrl(cik: string, accessionNumber: string, document: string): string {
  return `${SEC_WWW_BASE}/Archives/edgar/data/${Number(padCik(cik))}/${accessionNumber.replace(/-/g, '')}/${document}`;
}

const tickersFile = z.record(
  z.string(),
  z.object({ cik_str: z.number(), ticker: z.string(), title: z.string() }),
);

const recentFilings = z.object({
  accessionNumber: z.array(z.string()),
  filingDate: z.array(z.string()),
  reportDate: z.array(z.string()),
  form: z.array(z.string()),
  primaryDocument: z.array(z.string()),
  primaryDocDescription: z.array(z.string()).optional(),
  items: z.array(z.string()).optional(),
});

const submissionsFile = z.object({
  cik: z.union([z.string(), z.number()]),
  name: z.string(),
  tickers: z.array(z.string()).default([]),
  exchanges: z.array(z.string().nullable()).default([]),
  sicDescription: z.string().nullable().optional(),
  website: z.string().nullable().optional(),
  investorWebsite: z.string().nullable().optional(),
  filings: z.object({ recent: recentFilings }),
});

const factValue = z.object({
  start: z.string().optional(),
  end: z.string(),
  val: z.number(),
  accn: z.string().optional(),
  fy: z.number().nullable().optional(),
  fp: z.string().nullable().optional(),
  form: z.string(),
  filed: z.string(),
  frame: z.string().optional(),
});

const companyFactsFile = z.object({
  cik: z.union([z.string(), z.number()]),
  entityName: z.string(),
  facts: z.record(
    z.string(),
    z.record(
      z.string(),
      z.object({
        label: z.string().nullable().optional(),
        units: z.record(z.string(), z.array(factValue)),
      }),
    ),
  ),
});

/** SEC EDGAR adapter. Every request sends SEC_USER_AGENT and waits its turn in a token bucket. */
export class SecEdgarProvider implements EdgarProvider {
  readonly name = 'sec-edgar';
  private readonly fetchImpl: FetchLike;
  private readonly limiter: TokenBucket;
  private tickers: { day: string; entries: EdgarCompanyMatch[] } | null = null;

  constructor(
    private readonly options: {
      userAgent: string;
      fixtures?: FixtureStore;
      fetch?: FetchLike;
      limiter?: TokenBucket;
    },
  ) {
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
    this.limiter = options.limiter ?? new TokenBucket(REQUESTS_PER_SECOND, 1);
  }

  private async get(url: string, kind: string): Promise<string> {
    const live = async () => {
      await this.limiter.take();
      try {
        const { text } = await httpGet(this.fetchImpl, url, {
          label: `SEC ${kind}`,
          headers: { 'User-Agent': this.options.userAgent, 'Accept-Encoding': 'gzip, deflate' },
        });
        return text;
      } catch (error) {
        if (error instanceof HttpError && error.status === 403) {
          throw new Error(
            `SEC refused the request (HTTP 403). SEC requires a declared User-Agent with a contact email ("Name AdminContact@domain.com"): check SEC_USER_AGENT. Requests are also limited to 10 per second.`,
            { cause: error },
          );
        }
        if (error instanceof HttpError && error.status === 429) {
          throw new RetryableError('SEC rate limit reached (HTTP 429)', {
            status: 429,
            cause: error,
          });
        }
        throw error;
      }
    };
    return this.options.fixtures
      ? this.options.fixtures.run('sec-edgar', kind, { url }, live)
      : live();
  }

  private async tickerEntries(): Promise<EdgarCompanyMatch[]> {
    const day = new Date().toISOString().slice(0, 10);
    if (this.tickers?.day === day) return this.tickers.entries;
    const raw = tickersFile.parse(
      JSON.parse(await this.get(`${SEC_WWW_BASE}/files/company_tickers.json`, 'company_tickers')),
    );
    const entries = Object.values(raw).map((e) => ({
      cik: padCik(e.cik_str),
      ticker: e.ticker.toUpperCase(),
      title: e.title,
    }));
    this.tickers = { day, entries };
    return entries;
  }

  async tickerToCik(ticker: string): Promise<string | null> {
    const t = ticker.trim().toUpperCase();
    return (await this.tickerEntries()).find((e) => e.ticker === t)?.cik ?? null;
  }

  async searchCompanies(query: string, limit = 5): Promise<EdgarCompanyMatch[]> {
    const q = normaliseName(query);
    if (!q) return [];
    const scored = (await this.tickerEntries())
      .map((e) => {
        const name = normaliseName(e.title);
        const score = name === q ? 3 : name.startsWith(q) ? 2 : name.includes(q) ? 1 : 0;
        return { e, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.e.title.length - b.e.title.length);
    const seen = new Set<string>();
    const out: EdgarCompanyMatch[] = [];
    for (const { e } of scored) {
      if (seen.has(e.cik)) continue;
      seen.add(e.cik);
      out.push(e);
      if (out.length >= limit) break;
    }
    return out;
  }

  async getSubmissions(cik: string): Promise<EdgarSubmissions> {
    const raw = submissionsFile.parse(
      JSON.parse(
        await this.get(`${SEC_DATA_BASE}/submissions/CIK${padCik(cik)}.json`, 'submissions'),
      ),
    );
    const r = raw.filings.recent;
    return {
      cik: padCik(raw.cik),
      name: raw.name,
      tickers: raw.tickers,
      exchanges: raw.exchanges.filter((x): x is string => typeof x === 'string'),
      sicDescription: raw.sicDescription ?? null,
      website: raw.website ?? null,
      investorWebsite: raw.investorWebsite ?? null,
      filings: r.accessionNumber.map((accessionNumber, i) => ({
        accessionNumber,
        form: r.form[i] ?? '',
        filingDate: r.filingDate[i] ?? '',
        reportDate: r.reportDate[i] || null,
        primaryDocument: r.primaryDocument[i] ?? '',
        primaryDocDescription: r.primaryDocDescription?.[i] || null,
        items: r.items?.[i] || null,
      })),
    };
  }

  async getCompanyFacts(cik: string): Promise<EdgarCompanyFacts> {
    const raw = companyFactsFile.parse(
      JSON.parse(
        await this.get(
          `${SEC_DATA_BASE}/api/xbrl/companyfacts/CIK${padCik(cik)}.json`,
          'companyfacts',
        ),
      ),
    );
    const facts: EdgarCompanyFacts['facts'] = {};
    for (const [taxonomy, concepts] of Object.entries(raw.facts)) {
      facts[taxonomy] = {};
      for (const [concept, value] of Object.entries(concepts)) {
        facts[taxonomy][concept] = {
          label: value.label ?? null,
          units: Object.fromEntries(
            Object.entries(value.units).map(([unit, values]) => [
              unit,
              values.map((v) => ({
                start: v.start ?? null,
                end: v.end,
                val: v.val,
                accn: v.accn ?? null,
                fy: v.fy ?? null,
                fp: v.fp ?? null,
                form: v.form,
                filed: v.filed,
                frame: v.frame ?? null,
              })),
            ]),
          ),
        };
      }
    }
    return { cik: padCik(raw.cik), entityName: raw.entityName, facts };
  }

  async getFilingText(
    cik: string,
    accessionNumber: string,
    primaryDocument: string,
  ): Promise<EdgarFilingText> {
    const url = filingDocumentUrl(cik, accessionNumber, primaryDocument);
    const body = await this.get(url, 'filing');
    return { url, text: filingHtmlToText(body) };
  }
}

/** Filing HTML (often inline XBRL) to readable plain text: tables kept, images and links dropped. */
export function filingHtmlToText(html: string): string {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: 'img', format: 'skip' },
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'table', format: 'dataTable', options: { maxColumnWidth: 80 } },
      { selector: 'ix\\:header', format: 'skip' },
    ],
  })
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normaliseName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[.,'&]/g, ' ')
    .replace(
      /\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|llc|holdings?|group|the)\b/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}
