import { z } from 'zod';
import { slugify } from '../util';
import { shortlistedSchema, topicScoreOutputSchema } from './topic-score';
import { defineStage } from './types';

export const pickedTopicSchema = shortlistedSchema;
export type PickedTopic = z.infer<typeof pickedTopicSchema>;

export const topicPickPayloadSchema = z.object({ candidateId: z.string().min(1) });

/**
 * gate.topic: the shortlist waits for you on /topics. Approving with `{ candidateId }` makes
 * that candidate the gate's output, marks it picked, and turns the topic-search episode into
 * the episode for that topic (company, working title, slug).
 */
export const gateTopic = defineStage({
  name: 'gate.topic',
  version: 1,
  milestone: 1,
  isGate: true,
  inputSchema: topicScoreOutputSchema,
  outputSchema: pickedTopicSchema,
  decide(input, payload) {
    const { candidateId } = topicPickPayloadSchema.parse(payload);
    const pick = input.shortlist.find((c) => c.id === candidateId);
    if (!pick) throw new Error(`Candidate ${candidateId} is not on this episode's shortlist`);
    return pick;
  },
  async onDecision({ db, episodeId, decision, output }) {
    if (decision !== 'approved' || !output) return;
    await db.$transaction([
      db.topicCandidate.update({ where: { id: output.id }, data: { status: 'picked' } }),
      db.episode.update({
        where: { id: episodeId },
        data: {
          company: output.company,
          workingTitle: `${output.company}: ${output.angle}`.slice(0, 140),
          slug: `${slugify(`${output.company} ${output.angle}`, 50)}-${episodeId.slice(-6)}`,
        },
      }),
    ]);
  },
  run: () => Promise.reject(new Error('gate.topic is a gate: it is decided, not run')),
});
