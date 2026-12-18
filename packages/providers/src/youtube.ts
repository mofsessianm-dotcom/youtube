import type {
  QuotaUse,
  YouTubeChannel,
  YouTubeProvider,
  YouTubeSearchResult,
  YouTubeVideo,
} from "@tbbe/core";
import { getJson } from "./http";

const API = "https://www.googleapis.com/youtube/v3";

/** Parses ISO 8601 durations such as PT12M3S. */
export function parseIsoDuration(value: string | undefined): number | null {
  if (!value) return null;
  const m = value.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return null;
  const [, d, h, min, s] = m;
  return Number(d ?? 0) * 86400 + Number(h ?? 0) * 3600 + Number(min ?? 0) * 60 + Number(s ?? 0);
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** YouTube Data API v3 with an API key (public data only). */
export class YouTubeDataApiProvider implements YouTubeProvider {
  readonly name = "youtube";

  constructor(private readonly apiKey: string) {}

  private url(path: string, params: Record<string, string>): string {
    return `${API}/${path}?${new URLSearchParams({ ...params, key: this.apiKey })}`;
  }

  async searchVideos(query: string, maxResults: number): Promise<{ results: YouTubeSearchResult[]; quota: QuotaUse }> {
    const data = await getJson<{
      items?: { id: { videoId?: string }; snippet: { title: string; channelId: string; channelTitle: string; publishedAt: string } }[];
    }>("youtube", this.url("search", { part: "snippet", type: "video", q: query, maxResults: String(Math.min(maxResults, 50)) }));
    const results = (data.items ?? [])
      .filter((i) => i.id.videoId)
      .map((i) => ({
        videoId: i.id.videoId!,
        title: i.snippet.title,
        channelId: i.snippet.channelId,
        channelTitle: i.snippet.channelTitle,
        publishedAt: i.snippet.publishedAt,
      }));
    return { results, quota: { searchCalls: 1, units: 0 } };
  }

  async getVideos(ids: string[]): Promise<{ videos: YouTubeVideo[]; quota: QuotaUse }> {
    const videos: YouTubeVideo[] = [];
    let units = 0;
    for (const group of chunk(ids, 50)) {
      units += 1;
      const data = await getJson<{
        items?: {
          id: string;
          snippet: { title: string; channelId: string; channelTitle: string; publishedAt: string };
          statistics?: { viewCount?: string };
          contentDetails?: { duration?: string };
        }[];
      }>("youtube", this.url("videos", { part: "snippet,statistics,contentDetails", id: group.join(",") }));
      for (const i of data.items ?? []) {
        videos.push({
          id: i.id,
          title: i.snippet.title,
          channelId: i.snippet.channelId,
          channelTitle: i.snippet.channelTitle,
          publishedAt: i.snippet.publishedAt,
          viewCount: Number(i.statistics?.viewCount ?? 0),
          durationSeconds: parseIsoDuration(i.contentDetails?.duration),
        });
      }
    }
    return { videos, quota: { searchCalls: 0, units } };
  }

  async getChannels(ids: string[]): Promise<{ channels: YouTubeChannel[]; quota: QuotaUse }> {
    const channels: YouTubeChannel[] = [];
    let units = 0;
    for (const group of chunk(ids, 50)) {
      units += 1;
      const data = await getJson<{
        items?: {
          id: string;
          snippet: { title: string };
          statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean };
          contentDetails?: { relatedPlaylists?: { uploads?: string } };
        }[];
      }>("youtube", this.url("channels", { part: "snippet,statistics,contentDetails", id: group.join(",") }));
      for (const i of data.items ?? []) {
        channels.push({
          id: i.id,
          title: i.snippet.title,
          subscriberCount:
            i.statistics?.hiddenSubscriberCount || !i.statistics?.subscriberCount ? null : Number(i.statistics.subscriberCount),
          uploadsPlaylistId: i.contentDetails?.relatedPlaylists?.uploads ?? null,
        });
      }
    }
    return { channels, quota: { searchCalls: 0, units } };
  }

  async getRecentUploadIds(uploadsPlaylistId: string, max: number): Promise<{ videoIds: string[]; quota: QuotaUse }> {
    const data = await getJson<{ items?: { contentDetails: { videoId: string } }[] }>(
      "youtube",
      this.url("playlistItems", { part: "contentDetails", playlistId: uploadsPlaylistId, maxResults: String(Math.min(max, 50)) }),
    );
    return { videoIds: (data.items ?? []).map((i) => i.contentDetails.videoId), quota: { searchCalls: 0, units: 1 } };
  }
}
