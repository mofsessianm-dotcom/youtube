import { readInput } from '@tbbe/core';
import type { MockLlmHandler, MockLlmRequest } from './llm';

/**
 * Mock script stages. The draft is built only from the excerpts it is given (each claim
 * quotes its excerpt), lands around 1,650 words, and plants one claim whose number its evidence
 * doesn't contain; the mock fact-checker contradicts it and the mock reviser cuts it.
 */

const input = <T>(request: MockLlmRequest): T => readInput<T>(request.messages.at(-1)!.content);

interface WireParagraph {
  id: string;
  text: string;
  visualIntent: string;
  estSeconds: number;
  factual: boolean;
  hook: boolean;
}
interface WireClaim {
  id: string;
  text: string;
  type: 'number' | 'date' | 'name' | 'allegation' | 'quote' | 'general';
  excerptIds: string[];
}
interface WireScript {
  workingTitle: string;
  beats: { id: string; chapterTitle: string; paragraphs: WireParagraph[] }[];
  claims: WireClaim[];
  pronunciations: { term: string; phonetic: string }[];
}
interface Excerpt {
  id: string;
  text: string;
  source: { tier: number };
}

const BEATS = [
  ['cold_open', 'The Number Nobody Expected'],
  ['context', 'Before the Fall'],
  ['decision', 'The Decision'],
  ['consequences', 'What Followed'],
  ['turn', 'The Turn'],
  ['meaning', 'What It Means'],
] as const;

/** Framing sentences: no digits, no money, no banned phrases. */
const FILLER = [
  'It looked like a sensible bet at the time.',
  'Inside the company, few people questioned the plan.',
  'The people closest to it saw only the upside.',
  'Customers noticed the change before investors did.',
  'Competitors watched carefully and waited for an opening.',
  'That choice would shape everything that followed.',
  'Nobody in the boardroom wanted to be the one to object.',
  'The strategy depended on one assumption holding true.',
  'For a while, the assumption held.',
  'Then the market began to move in a different direction.',
  'Managers were told to stay the course.',
  'Every quarter brought a new explanation.',
  'Staff on the shop floor felt the pressure first.',
  'The plan had no easy way back.',
  'Outside observers started asking harder questions.',
  'The company kept its message simple and confident.',
  'The cost of being wrong kept rising.',
  'What happened next surprised almost everyone.',
];
const QUESTIONS = [
  'So why would anyone take that risk?',
  'What were they really betting on?',
  'And what did it cost them?',
  'Could anyone have stopped it?',
];

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const seconds = (s: string) => Math.round((words(s.replace(/\[\[c:[^\]]+\]\]/g, '')) / 150) * 60);

function filler(start: number, count: number): string {
  return Array.from({ length: count }, (_, i) => FILLER[(start + i) % FILLER.length]).join(' ');
}

function paragraph(id: number, text: string, factual: boolean, hook: boolean): WireParagraph {
  return {
    id: `p${id}`,
    text,
    visualIntent: factual
      ? 'chart: key figures from the filings'
      : 'stock: office exterior at dusk',
    estSeconds: seconds(text),
    factual,
    hook,
  };
}

export function buildMockScript(excerpts: Excerpt[], company: string): WireScript {
  const usable = excerpts.filter((e) => e.source.tier <= 2).slice(0, 18);
  const claims: WireClaim[] = usable.map((e, i) => ({
    id: `c${i + 1}`,
    text: e.text,
    type: /\d/.test(e.text) ? 'number' : 'general',
    excerptIds: [e.id],
  }));
  const planted: WireClaim = {
    id: 'c99',
    text: `Revenue at ${company} reached $9.9 billion that year.`,
    type: 'number',
    excerptIds: [usable[0]!.id],
  };
  let p = 0;
  let claimIndex = 0;
  const beats: WireScript['beats'] = [];
  let total = 0;
  for (const [beatId, title] of BEATS) {
    const paragraphs: WireParagraph[] = [];
    if (beatId === 'cold_open') {
      const c = claims[claimIndex++]!;
      const text = `${c.text} [[c:${c.id}]] ${QUESTIONS[0]}`;
      paragraphs.push(paragraph(++p, text, true, true));
    } else {
      const perBeat = beatId === 'decision' || beatId === 'consequences' ? 4 : 3;
      for (let i = 0; i < perBeat; i++) {
        const hook = i === 0;
        const c = claims[claimIndex++];
        const lead = hook ? `${QUESTIONS[(p + i) % QUESTIONS.length]} ` : '';
        const text = c
          ? `${lead}${c.text} [[c:${c.id}]] ${filler(p * 3 + i, 4)}`
          : `${lead}${filler(p * 3 + i, 6)}`;
        paragraphs.push(paragraph(++p, text, Boolean(c), hook));
      }
      if (beatId === 'consequences') {
        paragraphs.push(
          paragraph(++p, `${planted.text} [[c:${planted.id}]] ${filler(p, 3)}`, true, false),
        );
      }
    }
    beats.push({ id: beatId, chapterTitle: title, paragraphs });
    total += paragraphs.reduce((n, x) => n + words(x.text), 0);
  }
  // Pad with framing paragraphs to land inside 1,500-1,800 words.
  const meaning = beats.at(-1)!;
  while (total < 1650) {
    const text = filler(p * 5, 7);
    meaning.paragraphs.push(paragraph(++p, text, false, meaning.paragraphs.length % 2 === 0));
    total += words(text);
  }
  const used = new Set(
    beats.flatMap((b) =>
      b.paragraphs.flatMap((x) => [...x.text.matchAll(/\[\[c:(c\d+)\]\]/g)].map((m) => m[1])),
    ),
  );
  return {
    workingTitle: `${company}: the decision that changed everything (mock)`,
    beats,
    claims: [...claims, planted].filter((c) => used.has(c.id)),
    pronunciations: [{ term: company, phonetic: company.toUpperCase() }],
  };
}

const draft: MockLlmHandler = (request) => {
  const data = input<{ topic?: { company: string }; script?: WireScript; excerpts: Excerpt[] }>(
    request,
  );
  const company = data.topic?.company ?? data.script?.workingTitle.split(':')[0] ?? 'The company';
  return {
    data: buildMockScript(data.excerpts, company),
    usage: { inputTokens: 38_000, outputTokens: 21_000 },
  };
};

const numbersIn = (s: string) => (s.match(/\d[\d,.]*\d|\d/g) ?? []).map((n) => n.replace(/,/g, ''));

const factcheck: MockLlmHandler = (request) => {
  const { claim, evidence } = input<{ claim: { text: string }; evidence: { passage: string }[] }>(
    request,
  );
  const evidenceNumbers = new Set(evidence.flatMap((e) => numbersIn(e.passage)));
  const missing = numbersIn(claim.text).filter((n) => !evidenceNumbers.has(n));
  const supported = missing.length === 0;
  return {
    data: {
      verdict: supported ? 'supported' : 'contradicted',
      note: supported
        ? 'The evidence states this.'
        : `The evidence does not contain ${missing.join(', ')}.`,
      suggestedCorrection: supported ? null : (evidence[0]?.passage ?? null),
    },
    usage: { inputTokens: 1_500, outputTokens: 900 },
  };
};

const revise: MockLlmHandler = (request) => {
  const { script, failedClaims, editorNotes } = input<{
    script: WireScript;
    failedClaims: { id: string }[];
    editorNotes: string[];
  }>(request);
  const failed = new Set(failedClaims.map((c) => c.id));
  let next = 1000;
  const beats = script.beats.map((beat) => ({
    ...beat,
    paragraphs: beat.paragraphs.flatMap((p) => {
      const cites = [...p.text.matchAll(/\[\[c:(c\d+)\]\]/g)].map((m) => m[1]!);
      if (!cites.some((c) => failed.has(c))) return [p];
      // Cut, don't soften: replace the unsupported paragraph with framing narration.
      return [paragraph(next++, filler(next, 7), false, p.hook)];
    }),
  }));
  if (editorNotes.length > 0) {
    const meaning = beats.at(-1)!;
    meaning.paragraphs.push(
      paragraph(next++, 'That is the lesson this story leaves behind.', false, true),
    );
  }
  return {
    data: { ...script, beats, claims: script.claims.filter((c) => !failed.has(c.id)) },
    usage: { inputTokens: 40_000, outputTokens: 20_000 },
  };
};

export const M1_SCRIPT_MOCK_HANDLERS: Record<string, MockLlmHandler> = {
  'script.draft': draft,
  'script.factcheck': factcheck,
  'script.revise': revise,
};
