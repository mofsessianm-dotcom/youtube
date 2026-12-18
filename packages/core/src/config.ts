import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const PricingSchema = z.object({
  checkedAt: z.string(),
  sources: z.array(z.string().url()).min(1),
  anthropic: z.object({
    models: z.record(
      z.string(),
      z.object({ inputPerMTok: z.number().nonnegative(), outputPerMTok: z.number().nonnegative(), note: z.string().optional() }),
    ),
    webSearchPer1000: z.number().nonnegative(),
    webFetchNote: z.string().optional(),
  }),
  youtube: z.object({
    usdPerUnit: z.number().nonnegative(),
    dailyUnits: z.number().int().positive(),
    dailySearchCalls: z.number().int().positive(),
  }),
  mock: z.object({ usdPerCall: z.number().nonnegative() }),
});

const ProvidersConfigSchema = z.object({
  checkedAt: z.string(),
  anthropic: z.object({
    webSearchToolType: z.string().min(1),
    webFetchToolType: z.string().min(1),
    docs: z.array(z.string().url()),
  }),
  models: z.record(z.string(), z.string()).refine((m) => typeof m.default === "string", "models.default is required"),
  retries: z.object({ attempts: z.number().int().min(1).max(10), baseDelayMs: z.number().int().nonnegative() }),
});

const ScoringSchema = z.object({
  seedThemes: z.array(z.string().min(3)).min(1),
  candidatesPerRun: z.number().int().positive(),
  shortlistSize: z.number().int().positive(),
  weights: z
    .object({
      demand: z.number().nonnegative(),
      gap: z.number().nonnegative(),
      sourceability: z.number().nonnegative(),
      story: z.number().nonnegative(),
      evergreen: z.number().nonnegative(),
    })
    .refine((w) => Math.abs(w.demand + w.gap + w.sourceability + w.story + w.evergreen - 1) < 1e-6, {
      message: "scoring weights must add up to 1",
    }),
  demand: z.object({
    searchResults: z.number().int().positive(),
    topRelevantVideos: z.number().int().positive(),
    channelUploadsForMedian: z.number().int().positive(),
    minViewsFloor: z.number().int().nonnegative(),
  }),
  gap: z.object({ strongOutlierRatio: z.number().positive(), recentMonths: z.number().int().positive() }),
});

const SourceKind = z.enum([
  "sec_filing",
  "court_record",
  "company_statement",
  "official_data",
  "trade_press",
  "news",
  "other",
]);
const ClaimType = z.enum(["number", "date", "name", "allegation", "quote", "general"]);

const SourcesConfigSchema = z.object({
  tiers: z.record(
    z.enum(["1", "2", "3"]),
    z.object({ description: z.string(), kinds: z.array(SourceKind), mayBack: z.array(ClaimType) }),
  ),
  navigationOnly: z.array(z.string()),
  allegations: z.object({
    requiredSources: z.number().int().min(1),
    mustBeIndependentPublishers: z.boolean(),
    atLeastOneTierAtOrAbove: z.number().int().min(1).max(3),
  }),
  targets: z.object({ minSources: z.number().int().nonnegative(), minTier1ForPublicCompany: z.number().int().nonnegative() }),
});

const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const BrandKitSchema = z.object({
  channelName: z.string(),
  colors: z.object({
    background: hex,
    surface: hex,
    text: hex,
    mutedText: hex,
    accent: hex,
    positive: hex,
    negative: hex,
    chartSeries: z.array(hex).min(1),
  }),
  fonts: z.object({ heading: z.string(), body: z.string(), numbers: z.string() }),
  narrator: z.object({ provider: z.string(), voiceId: z.string(), notes: z.string().optional() }),
  charts: z.object({ style: z.string(), numberFormat: z.string() }),
  imageStyle: z.object({ prompt: z.string(), aspectRatio: z.string() }),
});

export type PricingConfig = z.infer<typeof PricingSchema>;
export type ProvidersConfig = z.infer<typeof ProvidersConfigSchema>;
export type ScoringConfig = z.infer<typeof ScoringSchema>;
export type SourcesConfig = z.infer<typeof SourcesConfigSchema>;
export type BrandKit = z.infer<typeof BrandKitSchema>;

export interface StudioConfig {
  pricing: PricingConfig;
  providers: ProvidersConfig;
  scoring: ScoringConfig;
  sources: SourcesConfig;
  brand: BrandKit;
}

export class ConfigError extends Error {}

function readJson<T>(path: string, schema: z.ZodType<T>): T {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new ConfigError(`Could not read ${path}: ${(err as Error).message}`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `- ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new ConfigError(`Invalid config in ${path}:\n${problems}`);
  }
  return parsed.data;
}

export function loadStudioConfig(repoRoot: string): StudioConfig {
  return {
    pricing: readJson(join(repoRoot, "config", "pricing.json"), PricingSchema),
    providers: readJson(join(repoRoot, "config", "providers.json"), ProvidersConfigSchema),
    scoring: readJson(join(repoRoot, "config", "scoring.json"), ScoringSchema),
    sources: readJson(join(repoRoot, "config", "sources.json"), SourcesConfigSchema),
    brand: readJson(join(repoRoot, "brand", "brand-kit.json"), BrandKitSchema),
  };
}

/** Model configured for a stage, falling back to the default. */
export function modelForStage(config: StudioConfig, stage: string): string {
  return config.providers.models[stage] ?? config.providers.models.default!;
}
