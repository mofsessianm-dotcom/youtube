import type { Db, Episode } from '@tbbe/db';
import { z } from 'zod';
import type { PipelineEngine } from '../engine/engine';

export const topicRequestSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('themes'), themes: z.array(z.string().trim().min(3)).min(1).max(10) }),
  z.object({ mode: z.literal('topic'), topic: z.string().trim().min(3).max(300) }),
]);
export type TopicRequest = z.infer<typeof topicRequestSchema>;

export const pastTopicSchema = z.object({ company: z.string(), angle: z.string() });
export type PastTopic = z.infer<typeof pastTopicSchema>;

/** Params of a main-pipeline episode: what was asked, and the past topics at that moment. */
export const topicSearchParamsSchema = z.object({
  request: topicRequestSchema,
  pastTopics: z.array(pastTopicSchema).default([]),
});
export type TopicSearchParams = z.infer<typeof topicSearchParamsSchema>;

/** Every topic already picked for an episode (so the channel never repeats one). */
export async function listPastTopics(db: Db): Promise<PastTopic[]> {
  const picked = await db.topicCandidate.findMany({
    where: { status: 'picked' },
    select: { company: true, angle: true },
    orderBy: { createdAt: 'asc' },
  });
  const seen = new Set<string>();
  return picked.filter((p) => {
    const key = `${p.company}\u0000${p.angle}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Starts a topic search: creates a main-pipeline episode whose params hold the request and a
 * snapshot of past topics (a snapshot, so the stage's input and key never drift), then starts it.
 */
export async function startTopicSearch(
  engine: PipelineEngine,
  db: Db,
  request: TopicRequest,
  options: { costCapUsd?: number } = {},
): Promise<Episode> {
  const params: TopicSearchParams = { request, pastTopics: await listPastTopics(db) };
  const label = request.mode === 'topic' ? request.topic : request.themes.join('; ');
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const episode = await engine.createEpisode({
    slug: `topic-search-${stamp}-${Math.random().toString(36).slice(2, 6)}`,
    workingTitle: `Topic search: ${label}`.slice(0, 140),
    pipeline: 'main',
    params,
    ...(options.costCapUsd !== undefined ? { costCapUsd: options.costCapUsd } : {}),
  });
  await engine.startEpisode(episode.id);
  return episode;
}
