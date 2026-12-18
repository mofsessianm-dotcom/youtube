/**
 * Capability interfaces. Implementations (live and mock) live in @tbbe/providers;
 * stages depend only on these types, so swapping free for paid is a config change.
 */

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  webSearchRequests: number;
  webFetchRequests: number;
}

export interface LlmMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LlmRequest {
  model: string;
  system?: string;
  messages: LlmMessage[];
  maxTokens?: number;
  temperature?: number;
  webSearch?: { maxUses?: number } | false;
  webFetch?: { maxUses?: number; maxContentTokens?: number } | false;
  signal?: AbortSignal;
  /** Free-text label used by mocks and logs, e.g. "topic.discover". */
  purpose?: string;
}

export interface LlmResponse {
  text: string;
  usage: LlmUsage;
  model: string;
  stopReason?: string;
}

export interface LlmProvider {
  readonly name: string;
  complete(request: LlmRequest): Promise<LlmResponse>;
}

export interface QuotaUse {
  /** search.list calls, which have their own daily bucket. */
  searchCalls: number;
  /** Units from the shared daily pool (videos.list, channels.list, playlistItems.list cost 1 each). */
  units: number;
}

export interface YouTubeSearchResult {
  videoId: string;
  title: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string;
}

export interface YouTubeVideo {
  id: string;
  title: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string;
  viewCount: number;
  durationSeconds: number | null;
}

export interface YouTubeChannel {
  id: string;
  title: string;
  subscriberCount: number | null;
  uploadsPlaylistId: string | null;
}

export interface YouTubeProvider {
  readonly name: string;
  searchVideos(query: string, maxResults: number): Promise<{ results: YouTubeSearchResult[]; quota: QuotaUse }>;
  getVideos(ids: string[]): Promise<{ videos: YouTubeVideo[]; quota: QuotaUse }>;
  getChannels(ids: string[]): Promise<{ channels: YouTubeChannel[]; quota: QuotaUse }>;
  getRecentUploadIds(uploadsPlaylistId: string, max: number): Promise<{ videoIds: string[]; quota: QuotaUse }>;
}

export interface EdgarCompany {
  cik: string;
  ticker: string;
  title: string;
}

export interface EdgarProvider {
  readonly name: string;
  findCompany(query: string): Promise<EdgarCompany | null>;
  getSubmissions(cik: string): Promise<Record<string, unknown>>;
  getCompanyFacts(cik: string): Promise<Record<string, unknown>>;
}

export interface Providers {
  mode: "mock" | "live";
  llm: LlmProvider;
  youtube: YouTubeProvider;
  edgar: EdgarProvider;
}
