import { startTopicSearch, topicRequestSchema } from '@tbbe/core';
import { z } from 'zod';
import { action, readJson } from '../../../../lib/api';
import { services } from '../../../../lib/server';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  request: topicRequestSchema,
  costCapUsd: z.number().positive().max(100).optional(),
});

/** Starts a topic search (seed themes or a typed topic) as a new episode. */
export async function POST(request: Request) {
  return action(async () => {
    const body = bodySchema.parse(await readJson(request));
    const { engine, db } = services();
    const episode = await startTopicSearch(engine, db, body.request, {
      ...(body.costCapUsd ? { costCapUsd: body.costCapUsd } : {}),
    });
    return { episodeId: episode.id };
  });
}
