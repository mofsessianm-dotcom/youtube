/**
 * Splits narration into what the script page renders: plain text, the sentence a claim marker
 * closes (highlighted by the claim's verdict), and the marker itself (a clickable chip).
 */
export type Segment =
  | { kind: 'text'; text: string }
  | { kind: 'claimed'; text: string; claimId: string }
  | { kind: 'marker'; claimId: string };

const MARKER = /\[\[c:([a-z0-9_-]+)\]\]/gi;
/** A sentence end followed by whitespace: "grew. Then" (not "$9.9" or "U.S.-based"). */
const SENTENCE_END = /[.!?]["”’)]?\s+/g;

/** Where the last sentence of `text` starts, ignoring a sentence end at the very end. */
function lastSentenceStart(text: string): number {
  const body = text.trimEnd();
  let start = 0;
  for (const m of body.matchAll(SENTENCE_END)) {
    const end = m.index + m[0].length;
    if (end < body.length) start = end;
  }
  return start;
}

export function segmentParagraph(text: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(MARKER)) {
    const before = text.slice(last, m.index);
    const claimId = m[1]!.toLowerCase();
    const cut = lastSentenceStart(before);
    if (cut > 0) out.push({ kind: 'text', text: before.slice(0, cut) });
    const claimed = before.slice(cut);
    if (claimed.trim()) out.push({ kind: 'claimed', text: claimed, claimId });
    else if (claimed) out.push({ kind: 'text', text: claimed });
    out.push({ kind: 'marker', claimId });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

/** Badge tone for a claim verdict; a marker without a claim counts as bad. */
export function verdictTone(verdict: string | undefined): 'ok' | 'warn' | 'bad' | 'idle' {
  switch (verdict) {
    case 'supported':
      return 'ok';
    case 'partial':
      return 'warn';
    case 'contradicted':
    case 'insufficient':
    case undefined:
      return 'bad';
    default:
      return 'idle';
  }
}
