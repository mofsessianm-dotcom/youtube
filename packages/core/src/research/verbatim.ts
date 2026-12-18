/**
 * Verbatim checks. A quote counts only if it appears in the source text character for
 * character, after normalising whitespace, curly quotes, dashes and non-breaking spaces (the
 * kind of differences HTML-to-text conversion introduces). Ellipses are not allowed: a quote
 * stitched from two places is not verbatim.
 */
export function normaliseForMatch(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface VerbatimResult {
  ok: boolean;
  reason?: string;
}

export function checkVerbatim(quote: string, sourceText: string, minLength = 20): VerbatimResult {
  const q = normaliseForMatch(quote);
  if (q.length < minLength) return { ok: false, reason: `shorter than ${minLength} characters` };
  if (/\.\.\.|\u2026/.test(q)) return { ok: false, reason: 'contains an ellipsis' };
  if (!normaliseForMatch(sourceText).includes(q))
    return { ok: false, reason: 'not found in the source' };
  return { ok: true };
}
