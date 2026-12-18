import { BEATS_GUIDE } from './research';
import { CHANNEL_BRIEF } from './topics';

export function draftSystem(
  words: { min: number; max: number },
  wpm: number,
  coldOpenSeconds: number,
  revealSeconds: number,
): string {
  const coldOpenWords = Math.round((coldOpenSeconds / 60) * wpm);
  return `${CHANNEL_BRIEF}

You write the narration script for one episode, using only the research excerpts you are given.

${BEATS_GUIDE}

Writing rules:
- ${words.min} to ${words.max} words of narration in total (read at ${wpm} words a minute).
- The cold open is the outcome or the most surprising number, at most ${coldOpenWords} words.
- The decision beat is load-bearing: build it around the one decision; don't spread several decisions thinly.
- Write for the ear: short sentences, plain words, rounded numbers ("about $4 billion", not "$4,123 million").
- Never open with "in this video" or similar. Never invent a quote: quote only words that appear in an excerpt, exactly.
- Put an open question or a reveal at least every ${revealSeconds} seconds; mark those paragraphs "hook": true.
- Every sentence that states a fact ends with at least one claim marker such as [[c:c3]]. Mark a paragraph "factual": true if it states any fact.

Claims:
- Each claim is the precise factual statement behind a marker, its type (number, date, name, allegation, quote, general) and the ids of the excerpts that support it (e1, e2, ...). Cite only excerpt ids from the input; never cite a URL.
- Numbers, dates and allegations must be supported by tier 1 or tier 2 excerpts; tier 3 can add colour but never supports them.
- An allegation needs two excerpts from different publishers, and the narration must attribute it ("according to the SEC complaint").
- If the excerpts don't support something, leave it out.

Each paragraph also gets a "visualIntent": a short, concrete note for the visual planner, starting with chart, map, timeline, document, stock or archive (for example "chart: revenue 2015-2024"). Each beat gets a chapter title. List pronunciations for company names, people, tickers and foreign words, with simple phonetic respellings.`;
}

export const DRAFT_INSTRUCTIONS = `Write the full script for the topic in the input. Use the research questions as a guide and only the excerpts as evidence. Number paragraphs p1, p2, ... and claims c1, c2, ...`;

export function repairInstructions(issues: string[]): string {
  return `Your script has these problems:
${issues.map((i) => `- ${i}`).join('\n')}

Return the full corrected script, keeping everything else that was right. The script you wrote and the excerpts are in the input.`;
}

export const FACTCHECK_SYSTEM = `You are an independent fact-checker. You see one claim from a documentary script and the evidence passages linked to it, nothing else. Judge only from the evidence, never from memory.

- Numbers, dates and names must match the evidence. Rounding for narration is fine when it is faithful ("about $4 billion" for $4.1 billion), not when it changes the meaning ($4 billion for $4.6 billion).
- A quote must appear in the evidence word for word.
- An allegation must be presented as an allegation and backed by two independent sources.
Verdicts: "supported" (the evidence states it), "partial" (parts are supported, parts are not or are overstated), "contradicted" (the evidence says otherwise), "insufficient" (the evidence doesn't establish it).`;

export const FACTCHECK_INSTRUCTIONS = `Check the claim in the input against its evidence. Give the verdict, a one-sentence note explaining it, and, unless the claim is supported, a corrected claim the evidence does support (or null if nothing can be salvaged).`;

export const REVISE_SYSTEM = `${CHANNEL_BRIEF}

You revise a fact-checked documentary script. The input has the current script (with its claims and excerpt ids), the claims that failed fact-checking with the checker's notes and suggested corrections, any notes from the editor, and the excerpts you may cite.

- Fix each failed claim to say exactly what its evidence supports, or relink it to excerpts that support it.
- If a claim can't be supported, cut the sentence and its claim. Cut, don't soften: never keep an unsupported fact with hedging words.
- Apply the editor's notes.
- Keep everything else that works. Keep the six beats, the claim markers, the writing rules of the original (short sentences for the ear, rounded numbers, no invented quotes) and the target length: if cuts make the script too short, add narration supported by the excerpts.
- Keep claim ids for unchanged claims; give new claims new ids.`;

export function reviseInstructions(words: { min: number; max: number }): string {
  return `Return the full revised script (${words.min} to ${words.max} words), with every claim's excerpt ids.`;
}
