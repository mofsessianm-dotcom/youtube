import { z } from 'zod';
import { scoringSchema, sourcesSchema } from '../config/m1';
import {
  RELEVANCE_INSTRUCTIONS,
  RELEVANCE_SYSTEM,
  SOURCEABILITY_INSTRUCTIONS,
  SOURCEABILITY_SYSTEM,
  STORY_INSTRUCTIONS,
  STORY_SYSTEM,
} from '../prompts/topics';
import type { StageContext } from './types';
import { classifySource } from '../research/tiers';
import { normaliseCompany } from '../topics/names';
import {
  demandScore,
  edgarSourceabilityScore,
  gapScore,
  isAnnualReport,
  type MeasureScores,
  outlierRatio,
  type ScoredVideo,
  totalScore,
  webSourceabilityScore,
} from '../topics/scoring';
import { clamp, mapLimit, median, round, withInput } from '../util';
import { llmOptions } from './llm';
import { defineStage } from './types';
import { topicDiscoverOutputSchema } from './topic-discover';

const candidateSchema = z.object({
  id: z.string(),
  company: z.string(),
  angle: z.string(),
  decisiveMoment: z.string(),
  logline: z.string(),
  ticker: z.string().nullable(),
});
type Candidate = z.infer<typeof candidateSchema>;

const inputSchema = z.object({
  candidates: z.array(candidateSchema).min(1),
  scoring: scoringSchema,
  sources: sourcesSchema,
});

const measureScoresSchema = z.object({
  demand: z.number(),
  gap: z.number(),
  sourceability: z.number(),
  story: z.number(),
  evergreen: z.number(),
});

export const shortlistedSchema = candidateSchema.extend({
  cik: z.string().nullable(),
  scores: measureScoresSchema,
  total: z.number(),
});
export type Shortlisted = z.infer<typeof shortlistedSchema>;

export const topicScoreOutputSchema = z.object({
  shortlist: z.array(shortlistedSchema).min(1),
  ranked: z.array(z.object({ id: z.string(), total: z.number() })),
});
export type TopicScoreOutput = z.infer<typeof topicScoreOutputSchema>;

const relevanceSchema = z.object({ relevant: z.array(z.number()) });
const submitSourcesSchema = z.object({
  sources: z.array(z.object({ url: z.string(), title: z.string(), publisher: z.string() })),
});
const storySchema = z.object({
  scores: z.array(
    z.object({
      id: z.string(),
      story: z.number(),
      evergreen: z.number(),
      notes: z.object({
        decisiveMoment: z.string(),
        stakes: z.string(),
        surprisingNumber: z.string(),
        clearOutcome: z.string(),
      }),
    }),
  ),
});

type Ctx = StageContext<z.infer<typeof inputSchema>>;

interface ChannelMemo {
  uploadsPlaylist: Map<string, string>;
  medianViews: Map<string, number | null>;
}

/** Demand evidence for one candidate: top search results with outlier ratios. */
async function demandEvidence(ctx: Ctx, c: Candidate, memo: ChannelMemo) {
  const { providers, config, input } = ctx;
  const cfg = input.scoring.demand;
  const query = `${c.company} ${c.angle}`.slice(0, 120);
  const search = await providers.youtube.searchVideos(query, { maxResults: cfg.searchResults });
  if (search.data.length === 0) return { query, videos: [] as ScoredVideo[] };

  const relevance = await providers.llm.completeJson(
    relevanceSchema,
    [
      {
        role: 'user',
        content: withInput(RELEVANCE_INSTRUCTIONS, {
          company: c.company,
          story: `${c.angle}: ${c.decisiveMoment}`,
          videos: search.data.map((v, i) => ({
            index: i,
            title: v.title,
            channel: v.channelTitle,
          })),
        }),
      },
    ],
    llmOptions(config, 'topic.relevance', { system: RELEVANCE_SYSTEM }),
  );
  const relevant = new Set(relevance.data.relevant);
  const stats = await providers.youtube.getVideoStats(search.data.map((v) => v.videoId));
  const byId = new Map(stats.data.map((s) => [s.videoId, s]));

  // Channel medians only for channels behind relevant videos (saves quota).
  const relevantChannels = [
    ...new Set(
      search.data
        .filter((_, i) => relevant.has(i))
        .map((v) => byId.get(v.videoId)?.channelId ?? v.channelId),
    ),
  ];
  const unknown = relevantChannels.filter((id) => !memo.uploadsPlaylist.has(id));
  if (unknown.length > 0) {
    const channels = await providers.youtube.getChannelStats(unknown);
    for (const ch of channels.data) memo.uploadsPlaylist.set(ch.channelId, ch.uploadsPlaylistId);
  }
  for (const channelId of relevantChannels) {
    if (memo.medianViews.has(channelId)) continue;
    const playlist = memo.uploadsPlaylist.get(channelId);
    if (!playlist) {
      memo.medianViews.set(channelId, null);
      continue;
    }
    const uploads = await providers.youtube.listChannelUploads(playlist, {
      maxResults: cfg.uploadsForMedian,
    });
    const uploadStats = uploads.data.length
      ? await providers.youtube.getVideoStats(uploads.data.map((u) => u.videoId))
      : { data: [] };
    memo.medianViews.set(channelId, median(uploadStats.data.map((u) => u.viewCount)));
  }

  const videos: ScoredVideo[] = search.data.map((v, i) => {
    const s = byId.get(v.videoId);
    const channelId = s?.channelId ?? v.channelId;
    const channelMedianViews = memo.medianViews.get(channelId) ?? null;
    const views = s?.viewCount ?? 0;
    return {
      videoId: v.videoId,
      title: v.title,
      channelId,
      channelTitle: v.channelTitle,
      publishedAt: s?.publishedAt ?? v.publishedAt,
      views,
      channelMedianViews,
      outlierRatio: relevant.has(i) ? outlierRatio(views, channelMedianViews) : null,
      relevant: relevant.has(i),
    };
  });
  return { query, videos };
}

/** EDGAR sourceability: public companies with annual reports score high. */
async function edgarEvidence(ctx: Ctx, c: Candidate) {
  const { edgar } = ctx.providers;
  let cik = c.ticker ? await edgar.tickerToCik(c.ticker) : null;
  if (!cik) {
    const matches = await edgar.searchCompanies(c.company, 3);
    cik =
      matches.find((m) => normaliseCompany(m.title) === normaliseCompany(c.company))?.cik ?? null;
  }
  if (!cik) return null;
  const subs = await edgar.getSubmissions(cik);
  const annual = subs.filings.filter((f) => isAnnualReport(f.form));
  return {
    cik,
    name: subs.name,
    annualReports: annual.length,
    latestAnnualReport: annual[0]
      ? {
          form: annual[0].form,
          filingDate: annual[0].filingDate,
          accessionNumber: annual[0].accessionNumber,
        }
      : null,
  };
}

export const topicScore = defineStage({
  name: 'topic.score',
  version: 1,
  milestone: 1,
  paid: true,
  inputSchema,
  outputSchema: topicScoreOutputSchema,
  resolveInput: (ctx) => {
    const discovered = topicDiscoverOutputSchema.parse(ctx.outputs.get('topic.discover'));
    return {
      candidates: discovered.candidates
        .filter((c) => c.status !== 'rejected')
        .map(({ id, company, angle, decisiveMoment, logline, ticker }) => ({
          id,
          company,
          angle,
          decisiveMoment,
          logline,
          ticker,
        })),
      scoring: ctx.config.scoring,
      sources: ctx.config.sources,
    };
  },
  async run(ctx) {
    const { input, providers, config, db, logger } = ctx;
    const cfg = input.scoring;
    const now = new Date();

    // Story and evergreen: one rubric call for every candidate.
    const story = await providers.llm.completeJson(
      storySchema,
      [
        {
          role: 'user',
          content: withInput(STORY_INSTRUCTIONS, {
            candidates: input.candidates.map(({ id, company, angle, decisiveMoment, logline }) => ({
              id,
              company,
              angle,
              decisiveMoment,
              logline,
            })),
          }),
        },
      ],
      llmOptions(config, 'topic.story', { system: STORY_SYSTEM }),
    );
    const storyById = new Map(story.data.scores.map((s) => [s.id, s]));
    const missing = input.candidates.filter((c) => !storyById.has(c.id));
    if (missing.length > 0) {
      throw new Error(`topic.score: the story rubric skipped ${missing.length} candidate(s)`);
    }

    // Demand, gap and EDGAR sourceability per candidate (YouTube and EDGAR calls are cheap).
    const memo: ChannelMemo = { uploadsPlaylist: new Map(), medianViews: new Map() };
    const measured = await mapLimit(input.candidates, 3, async (c) => {
      const demand = await demandEvidence(ctx, c, memo);
      const d = demandScore(demand.videos, cfg.demand);
      const g = gapScore(demand.videos, cfg.gap, now);
      const edgar = await edgarEvidence(ctx, c);
      const s = storyById.get(c.id)!;
      return { c, demand, d, g, edgar, story: s };
    });

    const scoresFor = (m: (typeof measured)[number], sourceability: number): MeasureScores => ({
      demand: m.d.score,
      gap: m.g.score,
      sourceability,
      story: round(clamp(m.story.story, 0, 10)),
      evergreen: round(clamp(m.story.evergreen, 0, 10)),
    });

    // Web sourceability only for the most promising candidates without EDGAR filings.
    const provisional = measured
      .map((m) => ({
        m,
        total: totalScore(
          scoresFor(
            m,
            m.edgar
              ? edgarSourceabilityScore(m.edgar.annualReports, cfg.sourceability.edgar)
              : cfg.sourceability.unsearchedScore,
          ),
          cfg.weights,
        ),
      }))
      .sort((a, b) => b.total - a.total);
    const toSearch = provisional
      .filter((p) => !p.m.edgar)
      .slice(0, cfg.sourceability.searchTopN)
      .map((p) => p.m.c.id);
    const web = new Map<
      string,
      { url: string; title: string; publisher: string; tier: 1 | 2 | 3 }[]
    >();
    await mapLimit(toSearch, 3, async (id) => {
      const c = input.candidates.find((x) => x.id === id)!;
      const result = await providers.llm.complete(
        [
          {
            role: 'user',
            content: withInput(SOURCEABILITY_INSTRUCTIONS, {
              company: c.company,
              story: `${c.angle}: ${c.decisiveMoment}`,
            }),
          },
        ],
        llmOptions(config, 'topic.sourceability', {
          system: SOURCEABILITY_SYSTEM,
          webSearch: {
            maxUses: config.models.purposes['topic.sourceability']?.webSearchMaxUses ?? 2,
            blockedDomains: input.sources.neverCite,
          },
          clientTools: [
            {
              name: 'submit_sources',
              description: 'Submit the sources found for the story.',
              inputSchema: submitSourcesSchema,
            },
          ],
        }),
      );
      const call = result.toolCalls?.find((t) => t.name === 'submit_sources');
      const parsed = call ? submitSourcesSchema.safeParse(call.input) : null;
      const sources = (parsed?.success ? parsed.data.sources : [])
        .map((s) => ({ ...s, ...classifySource(s.url, input.sources) }))
        .filter((s) => !s.neverCite)
        .map(({ url, title, publisher, tier }) => ({ url, title, publisher, tier }));
      web.set(id, sources);
    });

    const scored = measured.map((m) => {
      let sourceability: number;
      let sourceEvidence: Record<string, unknown>;
      if (m.edgar) {
        sourceability = edgarSourceabilityScore(m.edgar.annualReports, cfg.sourceability.edgar);
        sourceEvidence = { method: 'edgar', ...m.edgar };
      } else if (web.has(m.c.id)) {
        const found = web.get(m.c.id)!;
        const tier1 = found.filter((s) => s.tier === 1).length;
        const tier2 = found.filter((s) => s.tier === 2).length;
        sourceability = webSourceabilityScore(tier1, tier2, cfg.sourceability.web);
        sourceEvidence = { method: 'web', tier1, tier2, sources: found };
      } else {
        sourceability = cfg.sourceability.unsearchedScore;
        sourceEvidence = { method: 'unsearched' };
      }
      const scores = scoresFor(m, sourceability);
      return {
        m,
        scores,
        total: totalScore(scores, cfg.weights),
        evidence: {
          demand: {
            query: m.demand.query,
            medianOutlierRatio: m.d.medianRatio,
            videos: m.demand.videos.map((v) => ({
              ...v,
              url: `https://www.youtube.com/watch?v=${v.videoId}`,
              counted: m.d.counted.some((x) => x.videoId === v.videoId),
            })),
          },
          gap: { strongRecent: m.g.strongRecent.map((v) => v.videoId) },
          sourceability: sourceEvidence,
          story: m.story.notes,
        },
      };
    });
    scored.sort((a, b) => b.total - a.total);
    const shortlistIds = new Set(scored.slice(0, cfg.shortlistSize).map((s) => s.m.c.id));

    await db.$transaction(
      scored.map((s) =>
        db.topicCandidate.update({
          where: { id: s.m.c.id },
          data: {
            demandScore: s.scores.demand,
            gapScore: s.scores.gap,
            sourceabilityScore: s.scores.sourceability,
            storyScore: s.scores.story,
            evergreenScore: s.scores.evergreen,
            totalScore: s.total,
            evidence: s.evidence as object,
            cik: s.m.edgar?.cik ?? null,
            status: shortlistIds.has(s.m.c.id) ? 'shortlisted' : 'candidate',
          },
        }),
      ),
    );
    logger.info({ scored: scored.length, shortlisted: shortlistIds.size }, 'topics scored');
    return {
      shortlist: scored
        .filter((s) => shortlistIds.has(s.m.c.id))
        .map((s) => ({ ...s.m.c, cik: s.m.edgar?.cik ?? null, scores: s.scores, total: s.total })),
      ranked: scored.map((s) => ({ id: s.m.c.id, total: s.total })),
    };
  },
});
