import type { WritingConfig } from '../config/m1';
import type { ScriptBody } from './schema';
import { countWords, markersIn, narrationText, scriptWordCount, secondsFor } from './text';

export interface LintIssue {
  rule:
    | 'word_count'
    | 'cold_open_length'
    | 'factual_without_marker'
    | 'unknown_marker'
    | 'unsupported_claim'
    | 'banned_phrase'
    | 'unreferenced_claim'
    | 'reveal_gap';
  message: string;
  paragraphId?: string;
  claimId?: string;
}

export interface LintReport {
  passed: boolean;
  wordCount: number;
  estimatedSeconds: number;
  coldOpenSeconds: number;
  failures: LintIssue[];
  warnings: LintIssue[];
}

/** Digits, currency or a percent sign: a sentence with these states a fact. */
const LOOKS_FACTUAL = /\d|[$€£%]/;

/**
 * script.lint: deterministic, no LLM. Fails on word count outside the range, a cold open over
 * the limit, a factual paragraph without a marker (flagged factual, or containing numbers or
 * money), a marker without a claim, any verdict other than supported, or a banned phrase.
 * Warns on claims no paragraph cites and on long stretches without a question or reveal.
 */
export function lintScript(
  body: ScriptBody,
  verdicts: Map<string, string>,
  writing: WritingConfig,
): LintReport {
  const failures: LintIssue[] = [];
  const warnings: LintIssue[] = [];
  const wpm = writing.wordsPerMinute;
  const wordCount = scriptWordCount(body);
  if (wordCount < writing.words.min || wordCount > writing.words.max) {
    failures.push({
      rule: 'word_count',
      message: `${wordCount} words; the script must be ${writing.words.min} to ${writing.words.max}.`,
    });
  }
  const coldOpen = body.beats.find((b) => b.id === 'cold_open');
  const coldOpenSeconds = coldOpen
    ? secondsFor(
        coldOpen.paragraphs.reduce((n, p) => n + countWords(p.text), 0),
        wpm,
      )
    : 0;
  if (coldOpenSeconds > writing.coldOpenMaxSeconds) {
    failures.push({
      rule: 'cold_open_length',
      message: `The cold open runs about ${coldOpenSeconds} s; the limit is ${writing.coldOpenMaxSeconds} s.`,
    });
  }

  const claimIds = new Set(body.claims.map((c) => c.id.toLowerCase()));
  const cited = new Set<string>();
  const banned = writing.bannedPhrases.map((p) => p.toLowerCase());
  let secondsSinceHook = 0;
  for (const beat of body.beats) {
    for (const p of beat.paragraphs) {
      const markers = markersIn(p.text);
      markers.forEach((m) => cited.add(m));
      const spoken = narrationText(p.text);
      if (markers.length === 0 && (p.factual || LOOKS_FACTUAL.test(spoken))) {
        failures.push({
          rule: 'factual_without_marker',
          paragraphId: p.id,
          message: `${p.id} states facts but has no claim marker.`,
        });
      }
      for (const m of markers) {
        if (!claimIds.has(m)) {
          failures.push({
            rule: 'unknown_marker',
            paragraphId: p.id,
            claimId: m,
            message: `${p.id} cites [[c:${m}]], which is not a claim.`,
          });
        }
      }
      const lower = spoken.toLowerCase();
      for (const phrase of banned) {
        if (lower.includes(phrase)) {
          failures.push({
            rule: 'banned_phrase',
            paragraphId: p.id,
            message: `${p.id} uses the banned phrase "${phrase}".`,
          });
        }
      }
      secondsSinceHook = p.hook ? 0 : secondsSinceHook + secondsFor(countWords(p.text), wpm);
      if (secondsSinceHook > writing.revealEverySeconds) {
        warnings.push({
          rule: 'reveal_gap',
          paragraphId: p.id,
          message: `About ${secondsSinceHook} s without a question or reveal by the end of ${p.id}.`,
        });
        secondsSinceHook = 0;
      }
    }
  }
  for (const claim of body.claims) {
    const verdict = verdicts.get(claim.id) ?? 'unverified';
    if (verdict !== 'supported') {
      failures.push({
        rule: 'unsupported_claim',
        claimId: claim.id,
        message: `${claim.id} is ${verdict}: "${claim.text}"`,
      });
    }
    if (!cited.has(claim.id.toLowerCase())) {
      warnings.push({
        rule: 'unreferenced_claim',
        claimId: claim.id,
        message: `${claim.id} is not cited by any paragraph.`,
      });
    }
  }
  return {
    passed: failures.length === 0,
    wordCount,
    estimatedSeconds: secondsFor(wordCount, wpm),
    coldOpenSeconds,
    failures,
    warnings,
  };
}
