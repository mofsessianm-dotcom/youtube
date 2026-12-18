import { describe, expect, it } from 'vitest';
import { loadEngineConfig } from '../src/config/m1';
import { precheckClaim } from '../src/script/check';
import { lintScript } from '../src/script/lint';
import { normaliseScript } from '../src/script/normalise';
import type { ScriptBody, ScriptWire } from '../src/script/schema';
import type { LoadedClaim } from '../src/script/store';
import {
  claimCheckKey,
  countWords,
  markersIn,
  narrationText,
  quotedSpans,
  scriptWordCount,
} from '../src/script/text';

const { writing } = loadEngineConfig();
const BEATS = writing.beats;

const words = (n: number) => Array.from({ length: n }, () => 'story').join(' ') + '.';

/** A body with `perBeat` words of framing in each beat, plus the given paragraphs in "decision". */
function body(
  perBeat: number,
  extra: Partial<ScriptBody> = {},
  decision: ScriptBody['beats'][number]['paragraphs'] = [],
): ScriptBody {
  let n = 0;
  return {
    workingTitle: 'Test',
    beats: BEATS.map((id) => ({
      id,
      chapterTitle: id,
      paragraphs: [
        {
          id: `p${++n}`,
          text: words(id === 'cold_open' ? 60 : perBeat),
          visualIntent: 'stock',
          estSeconds: 0,
          factual: false,
          hook: true,
        },
        ...(id === 'decision' ? decision : []),
      ],
    })),
    claims: [],
    pronunciations: [],
    ...extra,
  };
}

describe('script text', () => {
  it('reads markers and strips them from narration', () => {
    const text = 'Revenue fell to about $4 billion [[c:c3]]. Then it recovered [[C:c4]] .';
    expect(markersIn(text)).toEqual(['c3', 'c4']);
    expect(narrationText(text)).toBe('Revenue fell to about $4 billion. Then it recovered.');
    expect(countWords(text)).toBe(9);
  });

  it('finds quoted spans and keys claims by text, type and excerpts', () => {
    expect(quotedSpans('The CEO said "we bet the whole company" in 2004.')).toEqual([
      'we bet the whole company',
    ]);
    const base = {
      text: 'Revenue was $4.1 billion.',
      type: 'number',
      excerpts: [
        { id: 'e1', text: 'x' },
        { id: 'e2', text: 'y' },
      ],
    };
    expect(claimCheckKey(base)).toBe(
      claimCheckKey({ ...base, excerpts: [...base.excerpts].reverse() }),
    );
    expect(claimCheckKey(base)).toBe(
      claimCheckKey({ ...base, text: 'Revenue  was $4.1 billion. ' }),
    );
    expect(claimCheckKey(base)).not.toBe(
      claimCheckKey({ ...base, text: 'Revenue was $4.2 billion.' }),
    );
    expect(claimCheckKey(base)).not.toBe(
      claimCheckKey({
        ...base,
        excerpts: [
          { id: 'e1', text: 'changed' },
          { id: 'e2', text: 'y' },
        ],
      }),
    );
  });
});

describe('script.lint rules', () => {
  const ok = () => body(300); // 60 + 5 * 300 = 1,560 words

  it('passes a clean script', () => {
    const report = lintScript(ok(), new Map(), writing);
    expect(report.failures).toEqual([]);
    expect(report.passed).toBe(true);
    expect(report.wordCount).toBe(scriptWordCount(ok()));
    expect(report.coldOpenSeconds).toBe(24);
  });

  it('fails a script outside 1,500 to 1,800 words', () => {
    expect(lintScript(body(200), new Map(), writing).failures.map((f) => f.rule)).toContain(
      'word_count',
    );
    expect(lintScript(body(400), new Map(), writing).failures.map((f) => f.rule)).toContain(
      'word_count',
    );
  });

  it('fails a cold open over 30 seconds', () => {
    const b = ok();
    b.beats[0]!.paragraphs[0]!.text = words(80);
    expect(lintScript(b, new Map(), writing).failures.map((f) => f.rule)).toContain(
      'cold_open_length',
    );
  });

  it('fails factual paragraphs without a marker, and markers without a claim', () => {
    const b = body(290, {}, [
      {
        id: 'p90',
        text: 'Sales fell 40 percent that year.',
        visualIntent: 'chart',
        estSeconds: 0,
        factual: false,
        hook: false,
      },
      {
        id: 'p91',
        text: 'The company changed course.',
        visualIntent: 'stock',
        estSeconds: 0,
        factual: true,
        hook: false,
      },
      {
        id: 'p92',
        text: 'It cost them dearly [[c:c7]].',
        visualIntent: 'stock',
        estSeconds: 0,
        factual: true,
        hook: false,
      },
    ]);
    const rules = lintScript(b, new Map(), writing).failures.map(
      (f) => `${f.rule}:${f.paragraphId}`,
    );
    expect(rules).toEqual(
      expect.arrayContaining([
        'factual_without_marker:p90',
        'factual_without_marker:p91',
        'unknown_marker:p92',
      ]),
    );
  });

  it('fails any claim that is not supported, and any banned phrase', () => {
    const b = body(
      290,
      { claims: [{ id: 'c1', text: 'x', type: 'general', excerptIds: ['e1'] }] },
      [
        {
          id: 'p90',
          text: 'In this video we look closely [[c:c1]].',
          visualIntent: 'stock',
          estSeconds: 0,
          factual: true,
          hook: false,
        },
      ],
    );
    const failures = lintScript(b, new Map([['c1', 'partial']]), writing).failures;
    expect(failures.map((f) => f.rule)).toEqual(
      expect.arrayContaining(['unsupported_claim', 'banned_phrase']),
    );
    expect(
      lintScript(b, new Map([['c1', 'supported']]), writing).failures.map((f) => f.rule),
    ).toEqual(['banned_phrase']);
  });

  it('warns after more than 90 seconds without a question or reveal', () => {
    const b = ok();
    for (const beat of b.beats) for (const p of beat.paragraphs) p.hook = false;
    expect(lintScript(b, new Map(), writing).warnings.some((w) => w.rule === 'reveal_gap')).toBe(
      true,
    );
  });
});

describe('normaliseScript', () => {
  const evidence = [
    { alias: 'e1', excerptId: 'db-1', tier: 1 },
    { alias: 'e2', excerptId: 'db-2', tier: 3 },
  ];
  const wire = (over: Partial<ScriptWire> = {}): ScriptWire => ({
    workingTitle: 'T',
    beats: BEATS.map((id) => ({
      id,
      chapterTitle: id,
      paragraphs: [
        {
          id: 'x',
          text:
            id === 'decision' ? 'Revenue was $4 billion [[c:c1]]. A guess [[c:c2]].' : 'Framing.',
          visualIntent: 'stock',
          estSeconds: 99,
          factual: id === 'decision',
          hook: true,
        },
      ],
    })),
    claims: [
      { id: 'c1', text: 'Revenue was $4 billion.', type: 'number', excerptIds: ['e1'] },
      { id: 'c2', text: 'A guess.', type: 'number', excerptIds: ['e2', 'e9'] },
      { id: 'c3', text: 'Never cited.', type: 'general', excerptIds: ['e1'] },
    ],
    pronunciations: [],
    ...over,
  });

  it('maps aliases to excerpt ids, renumbers paragraphs and recomputes timing', () => {
    const { body: out, issues } = normaliseScript(wire(), evidence, writing);
    expect(out?.beats.map((b) => b.paragraphs[0]!.id)).toEqual([
      'p1',
      'p2',
      'p3',
      'p4',
      'p5',
      'p6',
    ]);
    expect(out?.beats[0]!.paragraphs[0]!.estSeconds).toBe(0);
    expect(out?.claims.find((c) => c.id === 'c1')?.excerptIds).toEqual(['db-1']);
    expect(out?.claims.some((c) => c.id === 'c3')).toBe(false); // nothing cites it
    expect(issues).toEqual([
      'Claim c2 cites unknown excerpts: e9.',
      'Claim c2 is a number backed only by tier 3 sources; cite a tier 1 or 2 excerpt or cut it.',
    ]);
  });

  it('reports a missing beat and markers without claims', () => {
    const w = wire();
    w.beats = w.beats.filter((b) => b.id !== 'turn');
    w.beats[0]!.paragraphs[0]!.text = 'Hook [[c:c42]].';
    const { body: out, issues } = normaliseScript(w, evidence, writing);
    expect(out).toBeNull();
    expect(issues).toEqual(
      expect.arrayContaining([
        'The "turn" beat is missing.',
        'A paragraph cites [[c:c42]], but there is no claim c42.',
      ]),
    );
  });
});

describe('fact-check pre-checks', () => {
  const source = (tier: number, publisher: string) => ({
    tier,
    publisher,
    url: `https://${publisher}/x`,
  });
  const claim = (
    over: Partial<LoadedClaim>,
    excerpts: { text: string; tier: number; publisher: string }[],
  ): LoadedClaim =>
    ({
      id: 'id',
      key: 'c1',
      text: 'x',
      type: 'general',
      requiredSources: 1,
      verdict: 'unverified',
      verifierNote: null,
      suggestedCorrection: null,
      checkKey: 'k',
      excerpts: excerpts.map((e, i) => ({
        id: `e${i}`,
        text: e.text,
        locator: 'l',
        source: source(e.tier, e.publisher),
      })),
      ...over,
    }) as unknown as LoadedClaim;

  it('never lets tier 3 support a number', () => {
    const result = precheckClaim(
      claim({ type: 'number', text: 'Sales hit $5 billion.' }, [
        { text: 'Sales hit $5 billion.', tier: 3, publisher: 'blog.example' },
      ]),
    );
    expect(result).toMatchObject({ verdict: 'insufficient' });
  });

  it('needs two publishers for an allegation', () => {
    const one = claim({ type: 'allegation', requiredSources: 2 }, [
      { text: 'a', tier: 1, publisher: 'justice.gov' },
      { text: 'b', tier: 2, publisher: 'justice.gov' },
    ]);
    expect(precheckClaim(one)).toMatchObject({ verdict: 'insufficient' });
    const two = claim({ type: 'allegation', requiredSources: 2 }, [
      { text: 'a', tier: 1, publisher: 'justice.gov' },
      { text: 'b', tier: 2, publisher: 'reuters.com' },
    ]);
    expect('eligible' in precheckClaim(two)).toBe(true);
  });

  it('contradicts a quote that is not verbatim, and flags claims without excerpts', () => {
    const quote = claim({ type: 'quote', text: 'He said "we never saw it coming at all".' }, [
      { text: 'He said: we did not see it coming.', tier: 2, publisher: 'apnews.com' },
    ]);
    expect(precheckClaim(quote)).toMatchObject({ verdict: 'contradicted' });
    expect(precheckClaim(claim({}, []))).toMatchObject({ verdict: 'insufficient' });
  });
});
