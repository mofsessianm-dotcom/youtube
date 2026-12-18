import { z } from 'zod';
import { loadBrandKit } from './brand-kit';
import { loadJsonConfig } from './load';
import { loadPricing } from './pricing';
import type { EngineConfig } from '../stages/types';

const score = z.number().min(0).max(10);

// ---------- config/scoring.json ----------

export const scoringSchema = z.object({
  seedThemes: z.array(z.string().min(3)).min(1),
  discovery: z.object({ candidates: z.number().int().min(5).max(50) }),
  shortlistSize: z.number().int().min(1).max(10),
  weights: z
    .object({
      demand: z.number().min(0),
      gap: z.number().min(0),
      sourceability: z.number().min(0),
      story: z.number().min(0),
      evergreen: z.number().min(0),
    })
    .refine(
      (w) => Math.abs(w.demand + w.gap + w.sourceability + w.story + w.evergreen - 1) < 1e-6,
      {
        message: 'weights must add up to 1',
      },
    ),
  dedupe: z.object({ angleOverlapThreshold: z.number().min(0).max(1) }),
  demand: z.object({
    searchResults: z.number().int().min(1).max(50),
    topRelevant: z.number().int().min(1).max(50),
    uploadsForMedian: z.number().int().min(1).max(50),
    minViews: z.number().int().min(0),
    scoreAtRatio1: score,
    pointsPerDoubling: z.number().min(0),
  }),
  gap: z.object({
    strongOutlierRatio: z.number().positive(),
    recentMonths: z.number().int().positive(),
    penaltyPerStrongVideo: z.number().min(0),
  }),
  sourceability: z.object({
    edgar: z.object({
      minScore: score,
      maxScore: score,
      annualReportsForMax: z.number().int().positive(),
    }),
    web: z.object({ tier1Points: z.number().min(0), tier2Points: z.number().min(0) }),
    searchTopN: z.number().int().min(0),
    unsearchedScore: score,
  }),
});
export type ScoringConfig = z.infer<typeof scoringSchema>;

// ---------- config/sources.json ----------

const domain = z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'a bare domain like example.com');

export const sourcesSchema = z.object({
  note: z.string().optional(),
  tier1: z.object({
    secDomains: z.array(domain),
    courtDomains: z.array(domain),
    officialDomains: z.array(domain),
    officialSuffixes: z.array(z.string().regex(/^\.[a-z.]+$/)),
  }),
  tier2: z.object({ newsDomains: z.array(domain), tradePressDomains: z.array(domain) }),
  neverCite: z.array(domain),
  targets: z.object({
    minSources: z.number().int().min(1),
    minTier1Public: z.number().int().min(0),
  }),
  limits: z.object({
    maxCandidateUrls: z.number().int().min(1),
    maxSources: z.number().int().min(1),
    maxExcerptsPerSource: z.number().int().min(1),
    /** Characters of a document sent to extraction (longer documents are cut). */
    maxDocumentChars: z.number().int().min(1000),
    /** Fiscal years of XBRL facts in the financial-facts snapshot. */
    xbrlYears: z.number().int().min(1).max(30),
  }),
});
export type SourcesConfig = z.infer<typeof sourcesSchema>;

// ---------- config/models.json ----------

export const MODEL_PURPOSES = [
  'topic.discover',
  'topic.dedupe',
  'topic.relevance',
  'topic.sourceability',
  'topic.story',
  'research.plan',
  'research.search',
  'research.fetch',
  'research.extract',
  'script.draft',
  'script.factcheck',
  'script.revise',
] as const;
export type ModelPurpose = (typeof MODEL_PURPOSES)[number];

export const modelCallSchema = z.object({
  model: z.string().min(1),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  maxTokens: z.number().int().positive(),
  webSearchMaxUses: z.number().int().min(1).optional(),
  webFetchMaxUses: z.number().int().min(1).optional(),
  maxContentTokens: z.number().int().positive().optional(),
  concurrency: z.number().int().min(1).max(16).optional(),
});
export type ModelCall = z.infer<typeof modelCallSchema>;

export const modelsSchema = z
  .object({
    note: z.string().optional(),
    fallbacks: z.object({ enabled: z.boolean() }),
    purposes: z.record(z.string(), modelCallSchema),
  })
  .superRefine((cfg, ctx) => {
    for (const purpose of MODEL_PURPOSES) {
      if (!cfg.purposes[purpose]) {
        ctx.addIssue({ code: 'custom', path: ['purposes', purpose], message: 'missing' });
      }
    }
  });
export type ModelsConfig = z.infer<typeof modelsSchema>;

// ---------- config/writing.json ----------

export const BEAT_IDS = [
  'cold_open',
  'context',
  'decision',
  'consequences',
  'turn',
  'meaning',
] as const;
export type BeatId = (typeof BEAT_IDS)[number];

export const writingSchema = z
  .object({
    words: z.object({ min: z.number().int().positive(), max: z.number().int().positive() }),
    wordsPerMinute: z.number().positive(),
    coldOpenMaxSeconds: z.number().positive(),
    revealEverySeconds: z.number().positive(),
    beats: z.array(z.enum(BEAT_IDS)).length(6),
    bannedPhrases: z.array(z.string().min(2)),
  })
  .refine((w) => w.words.min < w.words.max, { message: 'words.min must be below words.max' });
export type WritingConfig = z.infer<typeof writingSchema>;

/** Loads and validates every config file the engine needs. */
export function loadEngineConfig(maxAttempts = 3): EngineConfig {
  return {
    pricing: loadPricing(),
    brandKit: loadBrandKit(),
    scoring: loadJsonConfig('config/scoring.json', scoringSchema),
    sources: loadJsonConfig('config/sources.json', sourcesSchema),
    models: loadJsonConfig('config/models.json', modelsSchema),
    writing: loadJsonConfig('config/writing.json', writingSchema),
    maxAttempts,
  };
}

/** A purpose's call settings as LlmCallOptions fields. */
export function callOptions(models: ModelsConfig, purpose: ModelPurpose) {
  const call = models.purposes[purpose]!;
  return {
    purpose,
    model: call.model,
    maxTokens: call.maxTokens,
    ...(call.effort ? { effort: call.effort } : {}),
  };
}
