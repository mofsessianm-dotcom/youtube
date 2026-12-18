import {
  sha256Hex,
  type WithQuota,
  type YouTubeChannelStats,
  type YouTubeProvider,
  type YouTubeSearchResult,
  type YouTubeVideoStats,
} from '@tbbe/core';

/** Deterministic pseudo-random numbers from a seed string. */
function seeded(seed: string): () => number {
  let state = Number.parseInt(sha256Hex(seed).slice(0, 8), 16);
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const day = 86_400_000;
const isoDaysAgo = (days: number) => new Date(Date.UTC(2026, 11, 1) - days * day).toISOString();

/** Fake YouTube Data API: same query, same answer. Quota is reported like the real API. */
export class MockYouTubeProvider implements YouTubeProvider {
  readonly name = 'mock-youtube';

  async searchVideos(
    query: string,
    options: { maxResults: number },
  ): Promise<WithQuota<YouTubeSearchResult[]>> {
    const rand = seeded(`search:${query}`);
    const data = Array.from({ length: options.maxResults }, (_, i) => {
      const channel = Math.floor(rand() * 8);
      return {
        videoId: `vid-${sha256Hex(`${query}:${i}`).slice(0, 11)}`,
        title: `${query} — documentary ${i + 1}`,
        channelId: `chan-${channel}`,
        channelTitle: `Mock Channel ${channel}`,
        publishedAt: isoDaysAgo(Math.floor(rand() * 1500)),
      };
    });
    return { data, quota: { bucket: 'search', amount: 1 } };
  }

  async getVideoStats(videoIds: string[]): Promise<WithQuota<YouTubeVideoStats[]>> {
    const data = videoIds.map((videoId) => {
      const rand = seeded(`video:${videoId}`);
      return {
        videoId,
        title: `Video ${videoId}`,
        channelId: `chan-${Math.floor(rand() * 8)}`,
        publishedAt: isoDaysAgo(Math.floor(rand() * 1500)),
        viewCount: Math.floor(10 ** (3 + rand() * 4)),
        durationSeconds: 300 + Math.floor(rand() * 1200),
      };
    });
    return { data, quota: { bucket: 'units', amount: 1 } };
  }

  async getChannelStats(channelIds: string[]): Promise<WithQuota<YouTubeChannelStats[]>> {
    const data = channelIds.map((channelId) => {
      const rand = seeded(`channel:${channelId}`);
      return {
        channelId,
        title: `Mock ${channelId}`,
        subscriberCount: Math.floor(10 ** (3 + rand() * 3)),
        videoCount: 20 + Math.floor(rand() * 400),
        uploadsPlaylistId: `UU${channelId}`,
      };
    });
    return { data, quota: { bucket: 'units', amount: 1 } };
  }

  async listChannelUploads(
    uploadsPlaylistId: string,
    options: { maxResults: number },
  ): Promise<WithQuota<YouTubeSearchResult[]>> {
    const data = Array.from({ length: options.maxResults }, (_, i) => ({
      videoId: `vid-${sha256Hex(`${uploadsPlaylistId}:${i}`).slice(0, 11)}`,
      title: `Upload ${i + 1}`,
      channelId: uploadsPlaylistId.replace(/^UU/, ''),
      channelTitle: `Mock ${uploadsPlaylistId}`,
      publishedAt: isoDaysAgo(i * 14),
    }));
    return { data, quota: { bucket: 'units', amount: 1 } };
  }
}
