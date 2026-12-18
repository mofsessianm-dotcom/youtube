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

export interface LlmCallOptions {
  /** Model id from config, e.g. "claude-sonnet-5-5". */
  model: string;
  maxTokens: number;
  system?: string;
  /** Web search server tool for this call; omitted means off. */
  webSearch?: { maxUses: number; allowedDomains?: string[]; blockedDomains?: string[] };
  /** Web fetch server tool for this call; omitted means off. */
  webFetch?: { maxUses: number };
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** What the call is for (usually the stage name). Used for logs, mocks and fixtures. */
  purpose: string;
}

/** Usage as the provider reports it. Costs are computed from these fields, never guessed. */
export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  webSearchRequests?: number;
  webFetchRequests?: number;
}

export interface LlmResult {
  text: string;
  /** The model that actually served the call. */
  model: string;
  stopReason: string;
  usage: LlmUsage;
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
}

export interface EdgarSubmissions {
  cik: string;
  name: string;
  tickers: string[];
  filings: EdgarFiling[];
}

export interface EdgarFactValue {
  end: string;
  val: number;
  fy: number | null;
  fp: string | null;
  form: string;
  filed: string;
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
  getSubmissions(cik: string): Promise<EdgarSubmissions>;
  getCompanyFacts(cik: string): Promise<EdgarCompanyFacts>;
}

export interface Providers {
  llm: LlmProvider;
  youtube: YouTubeProvider;
  edgar: EdgarProvider;
}
