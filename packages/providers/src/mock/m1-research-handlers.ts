import { readInput, sha256Hex } from '@tbbe/core';
import type { MockLlmHandler, MockLlmRequest } from './llm';

/**
 * Mock research: a plan, a search that finds a realistic mix of tier 1/2/3 URLs (plus a
 * Wikipedia link and an unfetchable page), page text for each URL, and extraction that quotes
 * the page verbatim, plus one invented quote the verbatim check must drop. Fictional content.
 */

const input = <T>(request: MockLlmRequest): T => readInput<T>(request.messages.at(-1)!.content);
const slugOf = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const plan: MockLlmHandler = (request) => {
  const { company, angle } = input<{ company: string; angle: string }>(request);
  const questions = [
    ['cold_open', `What is the single most surprising number in the story of ${company}?`],
    ['context', `How large was ${company} before the decision, in revenue and staff?`],
    ['context', `Who led ${company} at the time?`],
    ['decision', `What exactly did ${company} decide about ${angle}, and when?`],
    ['decision', `What alternatives did ${company} reject?`],
    ['decision', `What did executives say publicly about the decision?`],
    ['consequences', `How did revenue change in the three years after the decision?`],
    ['consequences', `How many jobs were affected?`],
    ['consequences', `Did regulators or courts get involved?`],
    ['turn', `What happened to ${company} in the end?`],
    ['meaning', `What do analysts say the story shows about business strategy?`],
    ['meaning', `Did competitors change course afterwards?`],
  ].map(([beat, question]) => ({ beat, question }));
  return {
    data: {
      questions,
      primarySources: [
        {
          kind: 'sec_filing',
          description: 'Annual report Item 1A Risk Factors',
          searchHint: `${company} 10-K`,
        },
        {
          kind: 'court_record',
          description: 'Any lawsuit over the decision',
          searchHint: `${company} lawsuit`,
        },
        {
          kind: 'news',
          description: 'Wire coverage at the time',
          searchHint: `${company} ${angle}`,
        },
      ],
      companyDomains: [`${slugOf(company)}.example`],
    },
    usage: { inputTokens: 900, outputTokens: 1_400 },
  };
};

const SEARCH_HOSTS = [
  ['https://www.justice.gov/opa/pr', 'Justice Department statement'],
  ['https://www.ftc.gov/news-events/news', 'FTC press release'],
  ['https://www.courtlistener.com/opinion', 'Court opinion'],
  ['https://www.reuters.com/business', 'Reuters report'],
  ['https://apnews.com/article', 'AP report'],
  ['https://www.wsj.com/articles', 'Wall Street Journal report'],
  ['https://www.bloomberg.com/news/articles', 'Bloomberg report'],
  ['https://techcrunch.com', 'TechCrunch report'],
  ['https://someblog.example.com/posts', 'Blog post'],
  ['https://en.wikipedia.org/wiki', 'Wikipedia article'],
  ['https://paywalled.example.com/story', 'Paywalled story'],
] as const;

const search: MockLlmHandler = (request) => {
  const { company, alreadyFound } = input<{ company: string; alreadyFound: string[] }>(request);
  const round = alreadyFound.length > 0 ? '-more' : '';
  const slug = slugOf(company);
  return {
    text: '',
    toolCalls: [
      {
        name: 'submit_candidates',
        input: {
          candidates: SEARCH_HOSTS.map(([base, kind]) => ({
            url: `${base}/${slug}${round}`,
            title: `${kind} on ${company} (mock)`,
            publisher: new URL(base).hostname,
            why: 'Covers the decision and its aftermath (mock).',
            questionIds: ['q4', 'q7'],
          })),
        },
      },
    ],
    webSearchResults: SEARCH_HOSTS.map(([base, kind]) => ({
      url: `${base}/${slug}${round}`,
      title: `${kind} on ${company}`,
      pageAge: 'March 3, 2009',
    })),
    usage: { inputTokens: 24_000, outputTokens: 1_100, webSearchRequests: 6 },
  };
};

/** Deterministic page text with numbers, dates and a quote, built from the URL. */
export function mockPageText(url: string): string {
  const n = Number.parseInt(sha256Hex(url).slice(0, 6), 16);
  const year = 2000 + (n % 15);
  const revenue = (1 + (n % 90) / 10).toFixed(1);
  const jobs = 500 + (n % 4500);
  return [
    `Mock source page for ${url}.`,
    `In ${year}, the board approved the decision after a two-day meeting.`,
    `Annual revenue at the time was about $${revenue} billion, according to the company's filings.`,
    `Within three years, the company had cut ${jobs.toLocaleString('en-US')} jobs.`,
    `"We believed it was the right call," the chief executive said in a statement that year.`,
    `Regulators opened an inquiry the following spring.`,
  ].join(' ');
}

const fetchPage: MockLlmHandler = (request) => {
  const { url } = input<{ url: string }>(request);
  if (url.includes('paywalled.example.com')) {
    return { text: 'DONE', usage: { inputTokens: 300, outputTokens: 5, webFetchRequests: 1 } };
  }
  return {
    text: 'DONE',
    fetchedDocuments: [
      {
        url,
        title: `Page at ${new URL(url).hostname}`,
        mediaType: 'text/plain',
        text: mockPageText(url),
        retrievedAt: '2026-12-18T00:00:00Z',
      },
    ],
    usage: { inputTokens: 2_600, outputTokens: 5, webFetchRequests: 1 },
  };
};

const extract: MockLlmHandler = (request) => {
  const { document } = input<{ document: string }>(request);
  // Sentence ends only: not the point in "$7.1" or the dots in a URL.
  const sentences = document
    .split(/(?<=[.!?]"?)\s+(?=["A-Z])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const passages = sentences
    .filter((s) => s.length >= 20 && !s.startsWith('Mock source page'))
    .slice(0, 4)
    .map((quote, i) => ({ quote, locator: `paragraph 1, sentence ${i + 2}`, questionIds: ['q4'] }));
  // A quote that is not in the document: the verbatim check must drop it.
  passages.push({
    quote: 'The company was the most admired brand in the world by far.',
    locator: 'nowhere',
    questionIds: ['q11'],
  });
  return { data: { passages }, usage: { inputTokens: 3_200, outputTokens: 450 } };
};

export const M1_RESEARCH_MOCK_HANDLERS: Record<string, MockLlmHandler> = {
  'research.plan': plan,
  'research.search': search,
  'research.fetch': fetchPage,
  'research.extract': extract,
};
