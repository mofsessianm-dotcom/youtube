import {
  approxTokens,
  hashJson,
  type EdgarCompany,
  type EdgarProvider,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type QuotaUse,
  type YouTubeChannel,
  type YouTubeProvider,
  type YouTubeSearchResult,
  type YouTubeVideo,
} from "@tbbe/core";

export type MockLlmHandler = (request: LlmRequest) => string | Promise<string>;

/** Deterministic stand-in for Claude. Register a handler per request purpose (stage name). */
export class MockLlmProvider implements LlmProvider {
  readonly name = "mock-llm";
  readonly calls: LlmRequest[] = [];

  constructor(private readonly handlers: Record<string, MockLlmHandler> = {}) {}

  on(purpose: string, handler: MockLlmHandler): this {
    this.handlers[purpose] = handler;
    return this;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    this.calls.push(request);
    const handler = request.purpose ? this.handlers[request.purpose] : undefined;
    const text = handler ? await handler(request) : JSON.stringify({ mock: true, purpose: request.purpose ?? null });
    const prompt = [request.system ?? "", ...request.messages.map((m) => m.content)].join("\n");
    return {
      text,
      model: request.model,
      stopReason: "end_turn",
      usage: {
        inputTokens: approxTokens(prompt),
        outputTokens: approxTokens(text),
        webSearchRequests: request.webSearch ? 1 : 0,
        webFetchRequests: 0,
      },
    };
  }
}

/** A seeded number in [0, 1) so mock data is stable across runs. */
function seeded(...parts: string[]): number {
  return parseInt(hashJson(parts).slice(0, 8), 16) / 0x100000000;
}

export class MockYouTubeProvider implements YouTubeProvider {
  readonly name = "mock-youtube";

  async searchVideos(query: string, maxResults: number): Promise<{ results: YouTubeSearchResult[]; quota: QuotaUse }> {
    const results = Array.from({ length: Math.min(maxResults, 15) }, (_, i) => {
      const channel = Math.floor(seeded(query, "channel", String(i)) * 6);
      return {
        videoId: `mockvid_${hashJson([query, i]).slice(0, 8)}`,
        title: `${query} (mock video ${i + 1})`,
        channelId: `mockchan_${channel}`,
        channelTitle: `Mock Channel ${channel}`,
        publishedAt: new Date(Date.UTC(2022, 0, 1) + Math.floor(seeded(query, String(i)) * 1000) * 86_400_000).toISOString(),
      };
    });
    return { results, quota: { searchCalls: 1, units: 0 } };
  }

  async getVideos(ids: string[]): Promise<{ videos: YouTubeVideo[]; quota: QuotaUse }> {
    const videos = ids.map((id) => ({
      id,
      title: `Mock video ${id}`,
      channelId: `mockchan_${Math.floor(seeded(id, "c") * 6)}`,
      channelTitle: "Mock Channel",
      publishedAt: "2024-01-01T00:00:00Z",
      viewCount: Math.floor(1_000 + seeded(id, "views") * 2_000_000),
      durationSeconds: 600 + Math.floor(seeded(id, "d") * 600),
    }));
    return { videos, quota: { searchCalls: 0, units: Math.ceil(ids.length / 50) } };
  }

  async getChannels(ids: string[]): Promise<{ channels: YouTubeChannel[]; quota: QuotaUse }> {
    const channels = ids.map((id) => ({
      id,
      title: `Mock Channel ${id}`,
      subscriberCount: Math.floor(10_000 + seeded(id, "subs") * 1_000_000),
      uploadsPlaylistId: `UU_${id}`,
    }));
    return { channels, quota: { searchCalls: 0, units: Math.ceil(ids.length / 50) } };
  }

  async getRecentUploadIds(uploadsPlaylistId: string, max: number): Promise<{ videoIds: string[]; quota: QuotaUse }> {
    const videoIds = Array.from({ length: Math.min(max, 15) }, (_, i) => `mockup_${hashJson([uploadsPlaylistId, i]).slice(0, 8)}`);
    return { videoIds, quota: { searchCalls: 0, units: 1 } };
  }
}

export class MockEdgarProvider implements EdgarProvider {
  readonly name = "mock-edgar";
  private readonly companies: EdgarCompany[] = [
    { cik: "0000320193", ticker: "AAPL", title: "Apple Inc." },
    { cik: "0001018724", ticker: "AMZN", title: "AMAZON COM INC" },
  ];

  async findCompany(query: string): Promise<EdgarCompany | null> {
    const q = query.trim().toLowerCase();
    return this.companies.find((c) => c.ticker.toLowerCase() === q || c.title.toLowerCase().startsWith(q)) ?? null;
  }

  async getSubmissions(cik: string): Promise<Record<string, unknown>> {
    return { cik, name: "Mock company", filings: { recent: { form: ["10-K", "10-Q", "8-K"], filingDate: ["2025-02-01", "2025-05-01", "2025-06-01"] } } };
  }

  async getCompanyFacts(cik: string): Promise<Record<string, unknown>> {
    return { cik, entityName: "Mock company", facts: {} };
  }
}
