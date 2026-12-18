import { randomUUID } from 'node:crypto';
import { storageKeys } from '@tbbe/storage';
import { z } from 'zod';
import { sourcesSchema } from '../config/m1';
import {
  EXTRACT_SYSTEM,
  extractInstructions,
  FETCH_INSTRUCTIONS,
  SEARCH_SYSTEM,
  searchInstructions,
} from '../prompts/research';
import { checkVerbatim } from '../research/verbatim';
import { classifySource, hostOf, type SourceKindName } from '../research/tiers';
import { extractTenKItems } from '../research/sections';
import { buildFactsSnapshot } from '../research/xbrl';
import { isAnnualReport } from '../topics/scoring';
import { mapLimit, withInput } from '../util';
import { concurrencyFor, llmOptions } from './llm';
import { researchPlanOutputSchema } from './research-plan';
import type { StageContext } from './types';
import { defineStage } from './types';

const inputSchema = z.object({ plan: researchPlanOutputSchema, sources: sourcesSchema });
type Ctx = StageContext<z.infer<typeof inputSchema>>;

export const researchCollectOutputSchema = z.object({
  sourceIds: z.array(z.string()).min(1),
  counts: z.object({
    sources: z.number().int(),
    excerpts: z.number().int(),
    tier1: z.number().int(),
    tier2: z.number().int(),
    tier3: z.number().int(),
  }),
  isPublic: z.boolean(),
  cik: z.string().nullable(),
  companyDomains: z.array(z.string()),
  rejectedQuotes: z.number().int(),
});
export type ResearchCollectOutput = z.infer<typeof researchCollectOutputSchema>;

const candidatesSchema = z.object({
  candidates: z.array(
    z.object({
      url: z.string(),
      title: z.string(),
      publisher: z.string(),
      why: z.string(),
      questionIds: z.array(z.string()),
    }),
  ),
});
const extractedSchema = z.object({
  passages: z.array(
    z.object({ quote: z.string(), locator: z.string(), questionIds: z.array(z.string()) }),
  ),
});

/** A source ready to store: snapshot text plus verified excerpts. */
interface PreparedSource {
  id: string;
  url: string;
  title: string;
  publisher: string;
  kind: SourceKindName;
  tier: 1 | 2 | 3;
  publishedAt: Date | null;
  text: string;
  excerpts: { text: string; locator: string }[];
}

const SEC_ARCHIVE =
  /^https?:\/\/(?:www\.)?sec\.gov\/Archives\/edgar\/data\/(\d+)\/(\d{18})\/([^/?#]+)$/i;

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t);
}

/** Public companies: XBRL financial facts (deterministic excerpts) and the latest 10-K's key items. */
async function collectEdgar(
  ctx: Ctx,
  cik: string,
  rejected: { n: number },
): Promise<{
  sources: PreparedSource[];
  domains: string[];
}> {
  const { edgar } = ctx.providers;
  const { plan, sources: cfg } = ctx.input;
  const out: PreparedSource[] = [];
  const subs = await edgar.getSubmissions(cik);
  const domains = [subs.website, subs.investorWebsite]
    .map((u) => (u ? hostOf(u.includes('://') ? u : `https://${u}`) : null))
    .filter((d): d is string => Boolean(d));

  const facts = await edgar.getCompanyFacts(cik);
  const snapshot = buildFactsSnapshot(facts, cfg.limits.xbrlYears);
  if (snapshot.lines.length > 0) {
    out.push({
      id: randomUUID(),
      url: `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`,
      title: `${subs.name}: annual financial data (SEC XBRL company facts)`,
      publisher: 'sec.gov',
      kind: 'sec_filing',
      tier: 1,
      publishedAt: null,
      text: snapshot.text,
      excerpts: snapshot.lines.map((l) => ({ text: l.text, locator: l.locator })),
    });
  }

  const annual = subs.filings.find((f) => isAnnualReport(f.form));
  if (annual) {
    const filing = await edgar.getFilingText(cik, annual.accessionNumber, annual.primaryDocument);
    const focus = extractTenKItems(
      filing.text,
      ['1A', '7'],
      Math.floor(cfg.limits.maxDocumentChars / 2),
    );
    const excerpts = await extractExcerpts(
      ctx,
      {
        url: filing.url,
        title: `${subs.name} ${annual.form} for ${annual.reportDate ?? annual.filingDate}`,
        text: focus,
      },
      plan.questions,
      rejected,
    );
    if (excerpts.length > 0) {
      out.push({
        id: randomUUID(),
        url: filing.url,
        title: `${subs.name} annual report (${annual.form}) filed ${annual.filingDate}`,
        publisher: 'sec.gov',
        kind: 'sec_filing',
        tier: 1,
        publishedAt: parseDate(annual.filingDate),
        text: filing.text,
        excerpts,
      });
    }
  }
  return { sources: out, domains };
}

async function searchCandidates(ctx: Ctx, exclude: Set<string>, feedback?: string) {
  const { plan, sources: cfg } = ctx.input;
  const result = await ctx.providers.llm.complete(
    [
      {
        role: 'user',
        content: withInput(searchInstructions(cfg.limits.maxCandidateUrls, feedback), {
          company: plan.topic.company,
          angle: plan.topic.angle,
          decisiveMoment: plan.topic.decisiveMoment,
          questions: plan.questions,
          primarySources: plan.primarySources,
          alreadyFound: [...exclude],
        }),
      },
    ],
    llmOptions(ctx.config, 'research.search', {
      system: SEARCH_SYSTEM,
      webSearch: {
        maxUses: ctx.config.models.purposes['research.search']?.webSearchMaxUses ?? 8,
        blockedDomains: cfg.neverCite,
      },
      clientTools: [
        {
          name: 'submit_candidates',
          description: 'Submit the candidate source URLs found.',
          inputSchema: candidatesSchema,
        },
      ],
    }),
  );
  const pageAge = new Map((result.webSearchResults ?? []).map((h) => [h.url, h.pageAge]));
  const call = result.toolCalls?.find((t) => t.name === 'submit_candidates');
  const parsed = call ? candidatesSchema.safeParse(call.input) : null;
  if (!parsed?.success) {
    ctx.logger.warn('research.search returned no candidate list');
    return [];
  }
  const seen = new Set(exclude);
  return parsed.data.candidates
    .filter((c) => {
      if (!/^https?:\/\//i.test(c.url) || seen.has(c.url)) return false;
      seen.add(c.url);
      return !classifySource(c.url, cfg).neverCite;
    })
    .slice(0, cfg.limits.maxCandidateUrls)
    .map((c) => ({ ...c, pageAge: pageAge.get(c.url) ?? null }));
}

/** The page's text: SEC archive documents directly (declared User-Agent), others via web fetch. */
async function fetchDocument(
  ctx: Ctx,
  url: string,
): Promise<{ title: string | null; text: string } | null> {
  const sec = SEC_ARCHIVE.exec(url);
  if (sec) {
    const [, cik, accession, doc] = sec as unknown as [string, string, string, string];
    const formatted = `${accession.slice(0, 10)}-${accession.slice(10, 12)}-${accession.slice(12)}`;
    const filing = await ctx.providers.edgar.getFilingText(cik, formatted, doc);
    return { title: null, text: filing.text };
  }
  const result = await ctx.providers.llm.complete(
    [{ role: 'user', content: withInput(FETCH_INSTRUCTIONS, { url }) }],
    llmOptions(ctx.config, 'research.fetch'),
  );
  const doc = result.fetchedDocuments?.find((d) => d.text.trim().length > 0);
  if (!doc) return null;
  return { title: doc.title, text: doc.text };
}

/** Verbatim passages that answer the questions; anything not found in the text is dropped. */
async function extractExcerpts(
  ctx: Ctx,
  doc: { url: string; title: string; text: string },
  questions: z.infer<typeof researchPlanOutputSchema>['questions'],
  rejected: { n: number },
): Promise<{ text: string; locator: string }[]> {
  const { sources: cfg } = ctx.input;
  const text = doc.text.slice(0, cfg.limits.maxDocumentChars);
  const result = await ctx.providers.llm.completeJson(
    extractedSchema,
    [
      {
        role: 'user',
        content: withInput(extractInstructions(cfg.limits.maxExcerptsPerSource), {
          source: { url: doc.url, title: doc.title },
          questions,
          document: text,
        }),
      },
    ],
    llmOptions(ctx.config, 'research.extract', { system: EXTRACT_SYSTEM }),
  );
  const kept: { text: string; locator: string }[] = [];
  for (const passage of result.data.passages.slice(0, cfg.limits.maxExcerptsPerSource)) {
    const check = checkVerbatim(passage.quote, text);
    if (check.ok)
      kept.push({ text: passage.quote.trim(), locator: passage.locator.trim() || 'unspecified' });
    else {
      rejected.n++;
      ctx.logger.debug({ url: doc.url, reason: check.reason }, 'dropped a non-verbatim quote');
    }
  }
  return kept;
}

async function collectWeb(
  ctx: Ctx,
  candidates: Awaited<ReturnType<typeof searchCandidates>>,
  domains: string[],
  rejected: { n: number },
): Promise<PreparedSource[]> {
  const { plan, sources: cfg } = ctx.input;
  const prepared = await mapLimit(
    candidates,
    concurrencyFor(ctx.config, 'research.extract', 3),
    async (c): Promise<PreparedSource | null> => {
      const doc = await fetchDocument(ctx, c.url);
      if (!doc) {
        ctx.logger.info({ url: c.url }, 'could not fetch source text (skipped)');
        return null;
      }
      const cls = classifySource(c.url, cfg, domains);
      const title = doc.title?.trim() || c.title;
      const excerpts = await extractExcerpts(
        ctx,
        { url: c.url, title, text: doc.text },
        plan.questions,
        rejected,
      );
      if (excerpts.length === 0) return null;
      return {
        id: randomUUID(),
        url: c.url,
        title,
        publisher: cls.publisher,
        kind: cls.kind,
        tier: cls.tier,
        publishedAt: parseDate(c.pageAge),
        text: doc.text,
        excerpts,
      } satisfies PreparedSource;
    },
  );
  return prepared.filter((p): p is PreparedSource => p !== null);
}

export const researchCollect = defineStage({
  name: 'research.collect',
  version: 1,
  milestone: 1,
  paid: true,
  inputSchema,
  outputSchema: researchCollectOutputSchema,
  resolveInput: (ctx) => ({
    plan: researchPlanOutputSchema.parse(ctx.outputs.get('research.plan')),
    sources: ctx.config.sources,
  }),
  async run(ctx) {
    const { plan, sources: cfg } = ctx.input;
    const rejected = { n: 0 };
    let cik = plan.topic.cik;
    if (!cik && plan.topic.ticker) cik = await ctx.providers.edgar.tickerToCik(plan.topic.ticker);

    const collected: PreparedSource[] = [];
    let domains = [...plan.companyDomains];
    if (cik) {
      const edgar = await collectEdgar(ctx, cik, rejected);
      collected.push(...edgar.sources);
      domains = [...new Set([...domains, ...edgar.domains])];
    }

    const tier1 = () => collected.filter((s) => s.tier === 1).length;
    const short = () =>
      collected.length < cfg.targets.minSources ||
      (cik !== null && tier1() < cfg.targets.minTier1Public);

    // Up to two search rounds: the second only if the targets aren't met.
    for (let round = 0; round < 2; round++) {
      if (round > 0 && !short()) break;
      const feedback =
        round === 0
          ? undefined
          : `So far ${collected.length} usable sources (${tier1()} tier 1). Find different ones${cik ? ', especially tier 1: filings, court records, regulator documents and the company’s own statements' : ''}.`;
      const candidates = await searchCandidates(
        ctx,
        new Set(collected.map((s) => s.url)),
        feedback,
      );
      const room = cfg.limits.maxSources - collected.length;
      collected.push(
        ...(await collectWeb(ctx, candidates.slice(0, Math.max(0, room)), domains, rejected)),
      );
    }

    if (short()) {
      throw new Error(
        `research.collect: found ${collected.length} usable sources (${tier1()} tier 1); the targets are ${cfg.targets.minSources} sources${cik ? ` and ${cfg.targets.minTier1Public} tier 1 for a public company` : ''} (config/sources.json). Resume to search again.`,
      );
    }

    // Snapshots first (orphan files are harmless), then every row in one transaction.
    const stored = [];
    for (const s of collected) {
      const key = storageKeys.sourceSnapshot(ctx.episodeId, s.id);
      const put = await ctx.storage.put(key, s.text);
      stored.push({ s, key, hash: put.contentHash });
    }
    const now = new Date();
    await ctx.db.$transaction([
      ...stored.map(({ s, key, hash }) =>
        ctx.db.source.create({
          data: {
            id: s.id,
            episodeId: ctx.episodeId,
            url: s.url,
            title: s.title.slice(0, 500),
            publisher: s.publisher,
            kind: s.kind,
            tier: s.tier,
            publishedAt: s.publishedAt,
            accessedAt: now,
            contentHash: hash,
            snapshotPath: key,
            stageRunId: ctx.runId,
          },
        }),
      ),
      ctx.db.excerpt.createMany({
        data: stored.flatMap(({ s }) =>
          s.excerpts.map((e) => ({
            sourceId: s.id,
            text: e.text,
            locator: e.locator.slice(0, 300),
          })),
        ),
      }),
    ]);
    const count = (tier: number) => collected.filter((s) => s.tier === tier).length;
    const excerpts = collected.reduce((n, s) => n + s.excerpts.length, 0);
    ctx.logger.info(
      { sources: collected.length, tier1: count(1), excerpts, rejectedQuotes: rejected.n },
      'research collected',
    );
    return {
      sourceIds: collected.map((s) => s.id),
      counts: {
        sources: collected.length,
        excerpts,
        tier1: count(1),
        tier2: count(2),
        tier3: count(3),
      },
      isPublic: cik !== null,
      cik,
      companyDomains: domains,
      rejectedQuotes: rejected.n,
    };
  },
});
