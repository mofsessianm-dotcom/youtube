import {
  QuotaExhaustedError,
  type WithQuota,
  type YouTubeChannelStats,
  type YouTubeProvider,
  type YouTubeSearchResult,
  type YouTubeVideoStats,
} from '@tbbe/core';
import { z } from 'zod';
import type { FixtureStore } from '../fixtures';
import { type FetchLike, HttpError, httpGet } from './http';

/** From the YouTube Data API v3 discovery document (rootUrl + servicePath). */
export const YOUTUBE_API_BASE = 'https://youtube.googleapis.com/youtube/v3';
const MAX_IDS_PER_CALL = 50;

const snippet = z.object({
  title: z.string(),
  channelId: z.string(),
  channelTitle: z.string().optional(),
  publishedAt: z.string(),
});

const searchResponse = z.object({
  items: z.array(z.object({ id: z.object({ videoId: z.string().optional() }), snippet })),
});
const videosResponse = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      snippet,
      statistics: z.object({ viewCount: z.string().optional() }).optional(),
      contentDetails: z.object({ duration: z.string().optional() }).optional(),
    }),
  ),
});
const channelsResponse = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      snippet: z.object({ title: z.string() }),
      statistics: z
        .object({
          subscriberCount: z.string().optional(),
          hiddenSubscriberCount: z.boolean().optional(),
          videoCount: z.string().optional(),
        })
        .optional(),
      contentDetails: z.object({ relatedPlaylists: z.object({ uploads: z.string() }) }),
    }),
  ),
});
const playlistItemsResponse = z.object({
  items: z.array(
    z.object({
      snippet: snippet.extend({ channelId: z.string() }),
      contentDetails: z.object({ videoId: z.string(), videoPublishedAt: z.string().optional() }),
    }),
  ),
});

/** ISO 8601 duration ("PT1H2M3S") to seconds. */
export function parseIsoDuration(value: string | undefined): number | null {
  if (!value) return null;
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(value);
  if (!m) return null;
  const [, d = '0', h = '0', min = '0', s = '0'] = m;
  return Number(d) * 86400 + Number(h) * 3600 + Number(min) * 60 + Number(s);
}

const QUOTA_REASONS = new Set(['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded']);

/**
 * YouTube Data API v3 with an API key (public data only). Each method reports the quota it
 * spent: search.list draws on its own bucket of 100 calls a day; videos.list, channels.list and
 * playlistItems.list cost 1 unit per call (per 50 ids) from the 10,000-unit daily pool.
 */
export class YouTubeDataApiProvider implements YouTubeProvider {
  readonly name = 'youtube';
  private readonly fetchImpl: FetchLike;

  constructor(
    private readonly options: { apiKey: string; fixtures?: FixtureStore; fetch?: FetchLike },
  ) {
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
  }

  private async get<S extends z.ZodType>(
    method: string,
    params: Record<string, string>,
    schema: S,
  ): Promise<z.infer<S>> {
    const live = async () => {
      const query = new URLSearchParams({ ...params, key: this.options.apiKey });
      try {
        const { text } = await httpGet(this.fetchImpl, `${YOUTUBE_API_BASE}/${method}?${query}`, {
          label: `YouTube ${method}`,
        });
        return JSON.parse(text) as unknown;
      } catch (error) {
        if (error instanceof HttpError && error.status === 403) {
          const reasons = [...error.body.matchAll(/"reason":\s*"([^"]+)"/g)].map((m) => m[1]!);
          if (reasons.some((r) => QUOTA_REASONS.has(r))) {
            throw new QuotaExhaustedError(
              `YouTube refused the call: daily quota exceeded (${reasons.join(', ')}). It resets at midnight Pacific Time.`,
            );
          }
        }
        throw error;
      }
    };
    // The key is never part of the fixture request.
    const raw = this.options.fixtures
      ? await this.options.fixtures.run('youtube', method, params, live)
      : await live();
    return schema.parse(raw);
  }

  async searchVideos(
    query: string,
    options: { maxResults: number; publishedAfter?: string },
  ): Promise<WithQuota<YouTubeSearchResult[]>> {
    const response = await this.get(
      'search',
      {
        part: 'snippet',
        type: 'video',
        order: 'relevance',
        q: query,
        maxResults: String(Math.min(options.maxResults, 50)),
        ...(options.publishedAfter ? { publishedAfter: options.publishedAfter } : {}),
      },
      searchResponse,
    );
    const data = response.items
      .filter((item) => item.id.videoId)
      .map((item) => ({
        videoId: item.id.videoId!,
        title: item.snippet.title,
        channelId: item.snippet.channelId,
        channelTitle: item.snippet.channelTitle ?? '',
        publishedAt: item.snippet.publishedAt,
      }));
    return { data, quota: { bucket: 'search', amount: 1 } };
  }

  async getVideoStats(videoIds: string[]): Promise<WithQuota<YouTubeVideoStats[]>> {
    const data: YouTubeVideoStats[] = [];
    const chunks = chunk(videoIds, MAX_IDS_PER_CALL);
    for (const ids of chunks) {
      const response = await this.get(
        'videos',
        { part: 'snippet,statistics,contentDetails', id: ids.join(','), maxResults: '50' },
        videosResponse,
      );
      for (const item of response.items) {
        data.push({
          videoId: item.id,
          title: item.snippet.title,
          channelId: item.snippet.channelId,
          publishedAt: item.snippet.publishedAt,
          viewCount: Number(item.statistics?.viewCount ?? 0),
          durationSeconds: parseIsoDuration(item.contentDetails?.duration),
        });
      }
    }
    return { data, quota: { bucket: 'units', amount: Math.max(1, chunks.length) } };
  }

  async getChannelStats(channelIds: string[]): Promise<WithQuota<YouTubeChannelStats[]>> {
    const data: YouTubeChannelStats[] = [];
    const chunks = chunk(channelIds, MAX_IDS_PER_CALL);
    for (const ids of chunks) {
      const response = await this.get(
        'channels',
        { part: 'snippet,statistics,contentDetails', id: ids.join(','), maxResults: '50' },
        channelsResponse,
      );
      for (const item of response.items) {
        data.push({
          channelId: item.id,
          title: item.snippet.title,
          subscriberCount:
            item.statistics?.hiddenSubscriberCount || item.statistics?.subscriberCount === undefined
              ? null
              : Number(item.statistics.subscriberCount),
          videoCount: Number(item.statistics?.videoCount ?? 0),
          uploadsPlaylistId: item.contentDetails.relatedPlaylists.uploads,
        });
      }
    }
    return { data, quota: { bucket: 'units', amount: Math.max(1, chunks.length) } };
  }

  async listChannelUploads(
    uploadsPlaylistId: string,
    options: { maxResults: number },
  ): Promise<WithQuota<YouTubeSearchResult[]>> {
    const response = await this.get(
      'playlistItems',
      {
        part: 'snippet,contentDetails',
        playlistId: uploadsPlaylistId,
        maxResults: String(Math.min(options.maxResults, 50)),
      },
      playlistItemsResponse,
    );
    const data = response.items.map((item) => ({
      videoId: item.contentDetails.videoId,
      title: item.snippet.title,
      channelId: item.snippet.channelId,
      channelTitle: item.snippet.channelTitle ?? '',
      publishedAt: item.contentDetails.videoPublishedAt ?? item.snippet.publishedAt,
    }));
    return { data, quota: { bucket: 'units', amount: 1 } };
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
