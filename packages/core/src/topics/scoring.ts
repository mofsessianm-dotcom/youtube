import type { ScoringConfig } from '../config/m1';
import { clamp, median, round } from '../util';

export interface ScoredVideo {
  videoId: string;
  title: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string;
  views: number;
  channelMedianViews: number | null;
  outlierRatio: number | null;
  relevant: boolean;
}

export function outlierRatio(views: number, channelMedian: number | null): number | null {
  if (channelMedian === null || channelMedian <= 0) return null;
  return round(views / channelMedian, 3);
}

/**
 * Demand: the median outlier ratio of the top relevant videos (in search order) that clear the
 * views floor, on a log scale: ratio 1 (a typical video for its channel) scores
 * `scoreAtRatio1`, each doubling adds `pointsPerDoubling`. No video over the floor scores 0.
 */
export function demandScore(
  videos: readonly ScoredVideo[],
  cfg: ScoringConfig['demand'],
): { score: number; medianRatio: number | null; counted: ScoredVideo[] } {
  const counted = videos
    .filter((v) => v.relevant && v.outlierRatio !== null && v.views >= cfg.minViews)
    .slice(0, cfg.topRelevant);
  const ratio = median(counted.map((v) => v.outlierRatio!));
  if (ratio === null || ratio <= 0) return { score: 0, medianRatio: null, counted };
  const score = clamp(cfg.scoreAtRatio1 + cfg.pointsPerDoubling * Math.log2(ratio), 0, 10);
  return { score: round(score), medianRatio: ratio, counted };
}

/**
 * Gap: a strong video (ratio ≥ strongOutlierRatio) from the last `recentMonths` means the story
 * was told well recently; each one costs `penaltyPerStrongVideo`. Older coverage is fine.
 */
export function gapScore(
  videos: readonly ScoredVideo[],
  cfg: ScoringConfig['gap'],
  now: Date,
): { score: number; strongRecent: ScoredVideo[] } {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - cfg.recentMonths);
  const strongRecent = videos.filter(
    (v) =>
      v.relevant &&
      v.outlierRatio !== null &&
      v.outlierRatio >= cfg.strongOutlierRatio &&
      new Date(v.publishedAt) >= cutoff,
  );
  return {
    score: round(clamp(10 - cfg.penaltyPerStrongVideo * strongRecent.length, 0, 10)),
    strongRecent,
  };
}

const ANNUAL_FORMS = new Set(['10-K', '10-K405', '10-KT', '20-F', '40-F']);

export function isAnnualReport(form: string): boolean {
  return ANNUAL_FORMS.has(form.toUpperCase());
}

export function edgarSourceabilityScore(
  annualReports: number,
  cfg: ScoringConfig['sourceability']['edgar'],
): number {
  if (annualReports <= 0) return cfg.minScore;
  const share = Math.min(1, annualReports / cfg.annualReportsForMax);
  return round(cfg.minScore + (cfg.maxScore - cfg.minScore) * share);
}

export function webSourceabilityScore(
  tier1: number,
  tier2: number,
  cfg: ScoringConfig['sourceability']['web'],
): number {
  return round(clamp(tier1 * cfg.tier1Points + tier2 * cfg.tier2Points, 0, 10));
}

export interface MeasureScores {
  demand: number;
  gap: number;
  sourceability: number;
  story: number;
  evergreen: number;
}

export function totalScore(scores: MeasureScores, weights: ScoringConfig['weights']): number {
  return round(
    scores.demand * weights.demand +
      scores.gap * weights.gap +
      scores.sourceability * weights.sourceability +
      scores.story * weights.story +
      scores.evergreen * weights.evergreen,
  );
}
