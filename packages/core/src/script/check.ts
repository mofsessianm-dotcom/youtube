import type { Db } from '@tbbe/db';
import { z } from 'zod';
import { FACTCHECK_INSTRUCTIONS, FACTCHECK_SYSTEM } from '../prompts/script';
import type { Logger } from '../logger';
import type { LlmProvider } from '../providers/types';
import { normaliseForMatch } from '../research/verbatim';
import { concurrencyFor, llmOptions } from '../stages/llm';
import type { EngineConfig } from '../stages/types';
import { mapLimit, withInput } from '../util';
import { type LoadedClaim, loadScript } from './store';
import { quotedSpans } from './text';

export type Verdict = 'supported' | 'partial' | 'contradicted' | 'insufficient';

const verdictSchema = z.object({
  verdict: z.enum(['supported', 'partial', 'contradicted', 'insufficient']),
  note: z.string(),
  suggestedCorrection: z.string().nullable(),
});

export interface CheckResult {
  verdict: Verdict;
  note: string;
  suggestedCorrection: string | null;
}

const NEEDS_TIER_1_OR_2 = new Set(['number', 'date', 'allegation']);

/**
 * Rules that need no model: tier 3 never supports numbers, dates or allegations; allegations
 * need two independent publishers (tier 1 or 2); a quote must appear verbatim in an excerpt.
 * Returns a verdict, or the excerpts the model may judge from.
 */
export function precheckClaim(
  claim: LoadedClaim,
): CheckResult | { eligible: LoadedClaim['excerpts'] } {
  if (claim.excerpts.length === 0) {
    return {
      verdict: 'insufficient',
      note: 'No excerpts are linked to this claim.',
      suggestedCorrection: null,
    };
  }
  const eligible = NEEDS_TIER_1_OR_2.has(claim.type)
    ? claim.excerpts.filter((e) => e.source.tier <= 2)
    : claim.excerpts;
  if (eligible.length === 0) {
    return {
      verdict: 'insufficient',
      note: `Tier 3 sources can't support a ${claim.type}; link a tier 1 or 2 source.`,
      suggestedCorrection: null,
    };
  }
  if (claim.type === 'allegation') {
    const publishers = new Set(eligible.map((e) => e.source.publisher ?? e.source.url));
    if (publishers.size < claim.requiredSources) {
      return {
        verdict: 'insufficient',
        note: 'Allegations need two independent sources from different publishers, at least one tier 1 or 2.',
        suggestedCorrection: null,
      };
    }
  }
  const quotes = quotedSpans(claim.text);
  if (quotes.length) {
    const evidence = eligible.map((e) => normaliseForMatch(e.text));
    const missing = quotes.filter((q) => !evidence.some((t) => t.includes(normaliseForMatch(q))));
    if (missing.length) {
      return {
        verdict: 'contradicted',
        note: `Quoted words don't appear verbatim in the linked excerpts: "${missing[0]}".`,
        suggestedCorrection: null,
      };
    }
  }
  return { eligible };
}

/**
 * Fact-checks the claims of one script version. Claims whose check key already has a verdict
 * (an unchanged claim from an earlier version) reuse it; the rest go through the pre-checks,
 * then one fresh-context model call each, seeing only the claim and its excerpts.
 */
export async function checkClaims(deps: {
  db: Db;
  llm: LlmProvider;
  config: EngineConfig;
  logger: Logger;
  episodeId: string;
  scriptVersionId: string;
}): Promise<{
  checked: number;
  reused: number;
  prechecked: number;
  verdicts: Record<Verdict, number>;
}> {
  const { db, llm, config, logger } = deps;
  const script = await loadScript(db, deps.scriptVersionId);
  const keys = script.claims.map((c) => c.checkKey).filter((k): k is string => Boolean(k));
  const earlier = await db.claim.findMany({
    where: {
      checkKey: { in: keys },
      verdict: { not: 'unverified' },
      scriptVersion: { episodeId: deps.episodeId },
      scriptVersionId: { not: deps.scriptVersionId },
    },
    orderBy: { checkedAt: 'desc' },
  });
  const reusable = new Map<string, (typeof earlier)[number]>();
  for (const c of earlier) if (c.checkKey && !reusable.has(c.checkKey)) reusable.set(c.checkKey, c);

  let checked = 0;
  let reused = 0;
  let prechecked = 0;
  const results = await mapLimit(
    script.claims,
    concurrencyFor(config, 'script.factcheck', 5),
    async (claim) => {
      if (claim.verdict !== 'unverified') return null; // already checked in this version
      const prior = claim.checkKey ? reusable.get(claim.checkKey) : undefined;
      if (prior) {
        reused++;
        return {
          claim,
          result: {
            verdict: prior.verdict as Verdict,
            note: prior.verifierNote ?? '',
            suggestedCorrection: prior.suggestedCorrection,
          },
        };
      }
      const pre = precheckClaim(claim);
      if ('verdict' in pre) {
        prechecked++;
        return { claim, result: pre };
      }
      checked++;
      const answer = await llm.completeJson(
        verdictSchema,
        [
          {
            role: 'user',
            content: withInput(FACTCHECK_INSTRUCTIONS, {
              claim: { text: claim.text, type: claim.type },
              evidence: pre.eligible.map((e) => ({
                passage: e.text,
                locator: e.locator,
                source: {
                  title: e.source.title,
                  publisher: e.source.publisher,
                  tier: e.source.tier,
                  kind: e.source.kind,
                  url: e.source.url,
                  published: e.source.publishedAt?.toISOString().slice(0, 10) ?? null,
                },
              })),
            }),
          },
        ],
        llmOptions(config, 'script.factcheck', { system: FACTCHECK_SYSTEM }),
      );
      return { claim, result: answer.data };
    },
  );

  const now = new Date();
  const updates = results.filter((r): r is NonNullable<typeof r> => r !== null);
  await db.$transaction(
    updates.map(({ claim, result }) =>
      db.claim.update({
        where: { id: claim.id },
        data: {
          verdict: result.verdict,
          verifierNote: result.note,
          suggestedCorrection: result.suggestedCorrection,
          checkedAt: now,
        },
      }),
    ),
  );
  const final = await db.claim.groupBy({
    by: ['verdict'],
    where: { scriptVersionId: deps.scriptVersionId },
    _count: { _all: true },
  });
  const verdicts: Record<Verdict, number> = {
    supported: 0,
    partial: 0,
    contradicted: 0,
    insufficient: 0,
  };
  for (const g of final) if (g.verdict in verdicts) verdicts[g.verdict as Verdict] = g._count._all;
  logger.info({ checked, reused, prechecked, verdicts }, 'claims checked');
  return { checked, reused, prechecked, verdicts };
}
