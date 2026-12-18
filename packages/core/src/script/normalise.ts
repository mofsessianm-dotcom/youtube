import type { WritingConfig } from '../config/m1';
import { scriptBodySchema, type ScriptBody, type ScriptWire } from './schema';
import { countWords, markersIn, secondsFor } from './text';

export interface EvidenceRef {
  alias: string;
  excerptId: string;
  tier: number;
}

/**
 * Turns the model's script into a valid body: beats in the configured order, paragraphs
 * numbered p1..pN, timings recomputed from word counts, excerpt aliases mapped to database ids.
 * Returns the problems a repair request should fix (unknown aliases, unsupported claims,
 * markers without claims, missing beats, numbers backed only by tier 3).
 */
export function normaliseScript(
  wire: ScriptWire,
  evidence: readonly EvidenceRef[],
  writing: WritingConfig,
): { body: ScriptBody | null; issues: string[] } {
  const issues: string[] = [];
  const byAlias = new Map(evidence.map((e) => [e.alias.toLowerCase(), e]));
  const beats = [];
  let n = 0;
  for (const beatId of writing.beats) {
    const matches = wire.beats.filter((b) => b.id === beatId);
    if (matches.length === 0) {
      issues.push(`The "${beatId}" beat is missing.`);
      continue;
    }
    if (matches.length > 1)
      issues.push(`The "${beatId}" beat appears ${matches.length} times; merge it into one.`);
    const paragraphs = matches
      .flatMap((b) => b.paragraphs)
      .filter((p) => p.text.trim())
      .map((p) => ({
        id: `p${++n}`,
        text: p.text.trim(),
        visualIntent: p.visualIntent.trim() || 'title card',
        estSeconds: secondsFor(countWords(p.text), writing.wordsPerMinute),
        factual: p.factual,
        hook: p.hook,
      }));
    if (paragraphs.length === 0) issues.push(`The "${beatId}" beat has no narration.`);
    beats.push({ id: beatId, chapterTitle: matches[0]!.chapterTitle.trim() || beatId, paragraphs });
  }

  const cited = new Set(beats.flatMap((b) => b.paragraphs.flatMap((p) => markersIn(p.text))));
  const claims = [];
  const seen = new Set<string>();
  for (const claim of wire.claims) {
    const id = claim.id.trim().toLowerCase();
    if (!/^c\d+$/.test(id)) {
      issues.push(`Claim id "${claim.id}" must look like c1, c2, ...`);
      continue;
    }
    if (seen.has(id)) {
      issues.push(`Claim ${id} is defined twice.`);
      continue;
    }
    seen.add(id);
    if (!cited.has(id)) continue; // a claim nothing cites is dropped
    const refs = claim.excerptIds.map((a) => byAlias.get(a.trim().toLowerCase()));
    const unknown = claim.excerptIds.filter((_, i) => !refs[i]);
    if (unknown.length) issues.push(`Claim ${id} cites unknown excerpts: ${unknown.join(', ')}.`);
    const known = refs.filter((r): r is EvidenceRef => Boolean(r));
    if (known.length === 0) {
      issues.push(
        `Claim ${id} ("${claim.text}") cites no valid excerpt; cite one or cut the sentence.`,
      );
      continue;
    }
    if (['number', 'date', 'allegation'].includes(claim.type) && known.every((r) => r.tier >= 3)) {
      issues.push(
        `Claim ${id} is a ${claim.type} backed only by tier 3 sources; cite a tier 1 or 2 excerpt or cut it.`,
      );
    }
    claims.push({
      id,
      text: claim.text.trim(),
      type: claim.type,
      excerptIds: [...new Set(known.map((r) => r.excerptId))],
    });
  }
  const claimIds = new Set(claims.map((c) => c.id));
  for (const m of cited) {
    if (!claimIds.has(m) && !seen.has(m))
      issues.push(`A paragraph cites [[c:${m}]], but there is no claim ${m}.`);
  }
  const parsed = scriptBodySchema.safeParse({
    workingTitle: wire.workingTitle.trim() || 'Untitled',
    beats,
    claims,
    pronunciations: wire.pronunciations,
  });
  if (!parsed.success) {
    issues.push(...parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
    return { body: null, issues };
  }
  return { body: parsed.data, issues };
}
