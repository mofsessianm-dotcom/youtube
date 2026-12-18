import type { z } from 'zod';

/**
 * Provider contracts. Each capability has a live and a mock implementation (packages/providers)
 * chosen by PROVIDERS. Stages only ever see these interfaces, wrapped by the budget guard.
 */

// ---------- LLM ----------

export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * A client tool the model can call to hand back structured results in a call that also uses
 * server tools (structured output can't be combined with web search, whose citations are
 * always on). The provider sends it with `strict: true`; calls come back in `toolCalls`.
 */
export interface LlmClientTool {
  name: string;
  description: string;
  inputSchema: z.ZodType;
}

export type LlmEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface LlmCallOptions {
  /** Model id from config, e.g. "claude-sonnet-5-5". */
  model: string;
  maxTokens: number;
  system?: string;
  /** Web search server tool for this call; omitted means off. */
  webSearch?: { maxUses: number; allowedDomains?: string[]; blockedDomains?: string[] };
  /** Web fetch server tool for this call; omitted means off. */
  webFetch?: { maxUses: number; maxContentTokens?: number };
  /** Client tools for handing back structured results (see LlmClientTool). */
  clientTools?: LlmClientTool[];
  effort?: LlmEffort;
  /** What the call is for (usually the stage name). Used for logs, mocks and fixtures. */
  purpose: string;
}

/** Usage as the provider reports it. Costs are computed from these fields, never guessed. */
export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens?: number;
  /** 5-minute cache writes. */
  cacheCreationInputTokens?: number;
  cacheCreation1hInputTokens?: number;
  webSearchRequests?: number;
  webFetchRequests?: number;
}

/** One model's share of a call: a refusal fallback runs several attempts on different models. */
export interface LlmAttempt {
  model: string;
  usage: LlmUsage;
}

export interface WebSearchHit {
  url: string;
  title: string;
  pageAge: string | null;
}

/** A page the web fetch tool read, with the text the API extracted. */
export interface FetchedDocument {
  url: string;
  title: string | null;
  mediaType: string;
  /** Plain text (for PDFs, empty: the API returns those as base64 documents). */
  text: string;
  retrievedAt: string | null;
}

export interface LlmResult {
  text: string;
  /** The model that produced the returned message. */
  model: string;
  stopReason: string;
  /** Usage of the attempt that produced the message. */
  usage: LlmUsage;
  /**
   * Every attempt, when the call ran on more than one model (refusal fallback). When present,
   * cost is computed from these instead of `usage`.
   */
  attempts?: LlmAttempt[];
  /** Calls the model made to the request's client tools. */
  toolCalls?: { name: string; input: unknown }[];
  webSearchResults?: WebSearchHit[];
  fetchedDocuments?: FetchedDocument[];
}

export interface LlmJsonResult<T> extends LlmResult {
  data: T;
}

export interface LlmProvider {
  /** Provider name recorded on CostEntries: "anthropic", "claude-cli" or "mock". */
  readonly name: string;
  complete(messages: LlmMessage[], options: LlmCallOptions): Promise<LlmResult>;
  completeJson<S extends z.ZodType>(
    schema: S,
    messages: LlmMessage[],
    options: LlmCallOptions,
  ): Promise<LlmJsonResult<z.infer<S>>>;
}

// ---------- YouTube ----------

/**
 * Quota spent by one call. search.list draws on its own daily bucket of calls; videos.list,
 * channels.list and playlistItems.list draw units from the daily pool.
 */
export interface YouTubeQuota {
  bucket: 'search' | 'units';
  amount: number;
}

export interface YouTubeSearchResult {
  videoId: string;
  title: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string;
}

export interface YouTubeVideoStats {
  videoId: string;
  title: string;
  channelId: string;
  publishedAt: string;
  viewCount: number;
  durationSeconds: number | null;
}

export interface YouTubeChannelStats {
  channelId: string;
  title: string;
  subscriberCount: number | null;
  videoCount: number;
  uploadsPlaylistId: string;
}

export interface WithQuota<T> {
  data: T;
  quota: YouTubeQuota;
}

export interface YouTubeProvider {
  readonly name: string;
  searchVideos(
    query: string,
    options: { maxResults: number; publishedAfter?: string },
  ): Promise<WithQuota<YouTubeSearchResult[]>>;
  getVideoStats(videoIds: string[]): Promise<WithQuota<YouTubeVideoStats[]>>;
  getChannelStats(channelIds: string[]): Promise<WithQuota<YouTubeChannelStats[]>>;
  listChannelUploads(
    uploadsPlaylistId: string,
    options: { maxResults: number },
  ): Promise<WithQuota<YouTubeSearchResult[]>>;
}

// ---------- EDGAR ----------

export interface EdgarFiling {
  accessionNumber: string;
  form: string;
  filingDate: string;
  reportDate: string | null;
  primaryDocument: string;
  primaryDocDescription?: string | null;
  /** 8-K item numbers, e.g. "2.02,9.01". */
  items?: string | null;
}

/**
 * From data.sec.gov/submissions/CIK##########.json. `filings` holds the recent filings (at
 * least a year, or the latest 1,000); older ones live in extra files the adapter may skip.
 */
export interface EdgarSubmissions {
  cik: string;
  name: string;
  tickers: string[];
  exchanges?: string[];
  sicDescription?: string | null;
  website?: string | null;
  investorWebsite?: string | null;
  filings: EdgarFiling[];
}

export interface EdgarFactValue {
  start?: string | null;
  end: string;
  val: number;
  /** Accession number of the filing that reported it. */
  accn?: string | null;
  fy: number | null;
  fp: string | null;
  form: string;
  filed: string;
  frame?: string | null;
}

export interface EdgarCompanyMatch {
  cik: string;
  ticker: string;
  title: string;
}

export interface EdgarFilingText {
  url: string;
  text: string;
}

export interface EdgarCompanyFacts {
  cik: string;
  entityName: string;
  /** taxonomy → concept → { label, units: unit → values } */
  facts: Record<
    string,
    Record<string, { label: string | null; units: Record<string, EdgarFactValue[]> }>
  >;
}

export interface EdgarProvider {
  readonly name: string;
  /** Ten-digit, zero-padded CIK, or null when the ticker is unknown. */
  tickerToCik(ticker: string): Promise<string | null>;
  /** Companies whose EDGAR conformed name contains the query (case-insensitive), best first. */
  searchCompanies(query: string, limit?: number): Promise<EdgarCompanyMatch[]>;
  getSubmissions(cik: string): Promise<EdgarSubmissions>;
  getCompanyFacts(cik: string): Promise<EdgarCompanyFacts>;
  /** A filing's primary document as plain text (from www.sec.gov/Archives). */
  getFilingText(
    cik: string,
    accessionNumber: string,
    primaryDocument: string,
  ): Promise<EdgarFilingText>;
}

export interface Providers {
  llm: LlmProvider;
  youtube: YouTubeProvider;
  edgar: EdgarProvider;
}
