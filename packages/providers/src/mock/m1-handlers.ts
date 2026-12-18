import { overlap, readInput, sha256Hex } from '@tbbe/core';
import type { MockLlmHandler, MockLlmRequest } from './llm';
import { M1_RESEARCH_MOCK_HANDLERS } from './m1-research-handlers';
import { M1_SCRIPT_MOCK_HANDLERS } from './m1-script-handlers';

/**
 * Mock answers for the milestone 1 stages. They read each prompt's INPUT (JSON) block, so they
 * respond to what was actually asked, and report usage in realistic ranges. All companies are
 * fictional: mock output must never look like real reporting.
 */

const input = <T>(request: MockLlmRequest): T => readInput<T>(request.messages.at(-1)!.content);
const pseudo = (seed: string, min: number, max: number) =>
  min + ((Number.parseInt(sha256Hex(seed).slice(0, 8), 16) % 1000) / 1000) * (max - min);

export const MOCK_COMPANIES = [
  ['Acme Widgets', 'betting the company on a single superstore format', 'ACME'],
  ['Northwind Traders', 'refusing to sell to a rival in 2004', null],
  ['Globex Corporation', 'the merger that doubled its debt', null],
  ['Initech', 'moving its servers in-house in 2009', null],
  ['Vandelay Industries', 'cutting its import business overnight', null],
  ['Soylent Foods', 'the recall it tried to keep quiet', null],
  ['Stark Freight', 'the price war with a discount carrier', null],
  ['Wonka Confections', 'raising prices during a sugar shortage', null],
  ['Pied Piper Audio', 'licensing its codec to a competitor', null],
  ['Hooli Devices', 'the phone it launched two years late', null],
  ['Massive Dynamic', 'the patent lawsuit it chose to fight', null],
  ['Cyberdyne Robotics', 'selling its factory division in 2011', null],
  ['Umbrella Pharmacy', 'the drug-pricing decision that drew regulators', null],
  ['Oscorp Chemicals', 'the plant it built in the wrong state', null],
  ['Tyrell Motors', 'scrapping its electric model in 2008', null],
  ['Wayne Logistics', 'the warehouse automation bet', null],
  ['Prestige Worldwide', 'the franchise expansion that outran its cash', null],
  ['Gringotts Lending', 'the subprime portfolio it bought in 2006', null],
  ['Dunder Paper', 'ignoring the move to digital invoices', null],
  ['Bluth Homes', 'building a model-home town before the crash', null],
  ['Sterling Ads', 'losing its biggest client over one pitch', null],
  ['Kramerica Goods', 'the oil-based bottle it never launched', null],
  ['Monarch Airways', 'the fuel-hedging bet of 2008', null],
  ['Halcyon Media', 'putting its archive behind a paywall', null],
  ['Ollivander Tools', 'refusing to sell through big-box stores', null],
  ['Zorg Electronics', 'outsourcing all manufacturing in one year', null],
] as const;

interface MockCandidate {
  company: string;
  angle: string;
  decisiveMoment: string;
  decisionYear: number;
  logline: string;
  ticker: string | null;
}

const discover: MockLlmHandler = (request) => {
  const { count, avoid } = input<{ count: number; avoid: { company: string; angle: string }[] }>(
    request,
  );
  const candidates: MockCandidate[] = MOCK_COMPANIES.slice(0, count).map(
    ([company, angle, ticker], i) => ({
      company,
      angle,
      decisiveMoment: `In ${2000 + i}, management chose ${angle}`,
      decisionYear: 2000 + i,
      logline: `${company} looked unbeatable. Then one decision, ${angle}, changed everything. This is the story of what it cost, who paid, and what it reveals about how businesses fail.`,
      ticker,
    }),
  );
  // Like a real model can, repeat a past episode's topic, so dedupe has something to catch.
  if (avoid[0] && candidates.length > 1) {
    candidates[candidates.length - 1] = {
      company: avoid[0].company,
      angle: avoid[0].angle,
      decisiveMoment: `The decision behind ${avoid[0].angle}`,
      decisionYear: 2005,
      logline: `Another look at ${avoid[0].company}.`,
      ticker: null,
    };
  }
  return { data: { candidates }, usage: { inputTokens: 1_800, outputTokens: 6_500 } };
};

const dedupe: MockLlmHandler = (request) => {
  const { pairs } = input<{
    pairs: { index: number; candidate: { angle: string }; past: { angle: string } }[];
  }>(request);
  return {
    data: {
      results: pairs.map((p) => ({
        index: p.index,
        sameStory: overlap(p.candidate.angle, p.past.angle) > 0.3,
        reason: 'mock comparison',
      })),
    },
    usage: { inputTokens: 400, outputTokens: 60 },
  };
};

const relevance: MockLlmHandler = (request) => {
  const { company, videos } = input<{
    company: string;
    videos: { index: number; title: string }[];
  }>(request);
  const word = company.split(' ')[0]!.toLowerCase();
  return {
    data: {
      relevant: videos.filter((v) => v.title.toLowerCase().includes(word)).map((v) => v.index),
    },
    usage: { inputTokens: 700, outputTokens: 40 },
  };
};

const sourceability: MockLlmHandler = (request) => {
  const { company } = input<{ company: string }>(request);
  const slug = company.toLowerCase().replace(/\W+/g, '-');
  return {
    text: '',
    toolCalls: [
      {
        name: 'submit_sources',
        input: {
          sources: [
            {
              url: `https://www.justice.gov/opa/pr/${slug}-settlement`,
              title: `${company} settlement (mock)`,
              publisher: 'justice.gov',
            },
            {
              url: `https://www.reuters.com/business/${slug}`,
              title: `${company} report (mock)`,
              publisher: 'Reuters',
            },
            {
              url: `https://en.wikipedia.org/wiki/${slug}`,
              title: company,
              publisher: 'Wikipedia',
            },
          ],
        },
      },
    ],
    usage: { inputTokens: 9_000, outputTokens: 300, webSearchRequests: 2 },
  };
};

const story: MockLlmHandler = (request) => {
  const { candidates } = input<{ candidates: { id: string; company: string }[] }>(request);
  return {
    data: {
      scores: candidates.map((c) => ({
        id: c.id,
        // Acme (the public company with filings) rates highest, so tests can rely on it.
        story:
          c.company === 'Acme Widgets'
            ? 10
            : Math.round(pseudo(`story:${c.company}`, 4, 9) * 10) / 10,
        evergreen:
          c.company === 'Acme Widgets'
            ? 9
            : Math.round(pseudo(`ever:${c.company}`, 5, 8.5) * 10) / 10,
        notes: {
          decisiveMoment: 'One clear decision (mock).',
          stakes: 'Hundreds of jobs and a market (mock).',
          surprisingNumber: 'A memorable figure (mock).',
          clearOutcome: 'The company never recovered (mock).',
        },
      })),
    },
    usage: { inputTokens: 5_500, outputTokens: 3_200 },
  };
};

export const M1_MOCK_HANDLERS: Record<string, MockLlmHandler> = {
  ...M1_RESEARCH_MOCK_HANDLERS,
  ...M1_SCRIPT_MOCK_HANDLERS,
  'topic.discover': discover,
  'topic.dedupe': dedupe,
  'topic.relevance': relevance,
  'topic.sourceability': sourceability,
  'topic.story': story,
};
