import { canonicalJson, sha256Hex } from '../json';
import type { ScriptBody } from './schema';

const MARKER = /\[\[c:([a-z0-9_-]+)\]\]/gi;

/** Claim ids referenced by a paragraph's markers, in order. */
export function markersIn(text: string): string[] {
  return [...text.matchAll(MARKER)].map((m) => m[1]!.toLowerCase());
}

/** What the narrator says: markers removed, spacing tidied. */
export function narrationText(text: string): string {
  return text
    .replace(MARKER, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function countWords(text: string): number {
  const words = narrationText(text).match(/[A-Za-z0-9$€£%][\w$€£%'’.,-]*/g);
  return words ? words.length : 0;
}

export function secondsFor(words: number, wordsPerMinute: number): number {
  return Math.round((words / wordsPerMinute) * 60);
}

export function scriptWordCount(body: ScriptBody): number {
  return body.beats.reduce(
    (total, beat) => total + beat.paragraphs.reduce((n, p) => n + countWords(p.text), 0),
    0,
  );
}

/** Identity of a claim for verdict reuse: its text, type and the excerpts it cites. */
export function claimCheckKey(claim: {
  text: string;
  type: string;
  excerpts: { id: string; text: string }[];
}): string {
  return sha256Hex(
    canonicalJson({
      text: claim.text.replace(/\s+/g, ' ').trim(),
      type: claim.type,
      excerpts: [...claim.excerpts].sort((a, b) => a.id.localeCompare(b.id)),
    }),
  );
}

/** Text in straight or curly double quotes inside a claim (for the verbatim quote rule). */
export function quotedSpans(text: string): string[] {
  return [...text.matchAll(/["\u201c]([^"\u201d]{8,})["\u201d]/g)].map((m) => m[1]!.trim());
}
