import { z } from 'zod';
import { scoringSchema } from '../config/m1';
import {
  DEDUPE_INSTRUCTIONS,
  DEDUPE_SYSTEM,
  DISCOVER_SYSTEM,
  discoverInstructions,
} from '../prompts/topics';
import { normaliseCompany, overlap } from '../topics/names';
import { pastTopicSchema, topicRequestSchema, topicSearchParamsSchema } from '../topics/search';
import { withInput } from '../util';
import { llmOptions } from './llm';
import { defineStage } from './types';

const inputSchema = z.object({
  request: topicRequestSchema,
  pastTopics: z.array(pastTopicSchema),
  count: z.number().int().positive(),
  dedupe: scoringSchema.shape.dedupe,
});

/** What the model returns (structured output: no length or range constraints in this schema). */
const proposalSchema = z.object({
  candidates: z.array(
    z.object({
      company: z.string(),
      angle: z.string(),
      decisiveMoment: z.string(),
      decisionYear: z.number().nullable(),
      logline: z.string(),
      ticker: z.string().nullable(),
    }),
  ),
});

const dedupeAnswerSchema = z.object({
  results: z.array(z.object({ index: z.number(), sameStory: z.boolean(), reason: z.string() })),
});

export const discoveredCandidateSchema = z.object({
  id: z.string(),
  company: z.string().min(1),
  angle: z.string().min(1),
  decisiveMoment: z.string().min(1),
  decisionYear: z.number().int().nullable(),
  logline: z.string().min(1),
  ticker: z.string().nullable(),
  status: z.enum(['candidate', 'rejected']),
  rejectReason: z.string().nullable(),
});
export type DiscoveredCandidate = z.infer<typeof discoveredCandidateSchema>;

export const topicDiscoverOutputSchema = z.object({
  candidates: z.array(discoveredCandidateSchema),
});

type Proposal = z.infer<typeof proposalSchema>['candidates'][number];

export const topicDiscover = defineStage({
  name: 'topic.discover',
  version: 1,
  milestone: 1,
  paid: true,
  inputSchema,
  outputSchema: topicDiscoverOutputSchema,
  resolveInput: (ctx) => {
    const params = topicSearchParamsSchema.parse(ctx.episode.params);
    return {
      request: params.request,
      pastTopics: params.pastTopics,
      count: ctx.config.scoring.discovery.candidates,
      dedupe: ctx.config.scoring.dedupe,
    };
  },
  async run(ctx) {
    const { input, providers, config, db, logger } = ctx;
    const proposal = await providers.llm.completeJson(
      proposalSchema,
      [
        {
          role: 'user',
          content: withInput(discoverInstructions(input.count), {
            request: input.request,
            count: input.count,
            avoid: input.pastTopics,
          }),
        },
      ],
      llmOptions(config, 'topic.discover', { system: DISCOVER_SYSTEM }),
    );
    const proposals = proposal.data.candidates
      .map((c) => ({
        ...c,
        company: c.company.trim(),
        angle: c.angle.trim(),
        ticker: c.ticker?.trim().toUpperCase() || null,
        decisionYear: c.decisionYear === null ? null : Math.round(c.decisionYear),
      }))
      .filter((c) => c.company && c.angle && c.decisiveMoment && c.logline)
      .slice(0, input.count);
    if (proposals.length < Math.min(5, input.count)) {
      throw new Error(
        `topic.discover: the model proposed only ${proposals.length} usable candidates`,
      );
    }

    // Duplicates: within this batch, then against past episodes.
    const reasons = new Map<number, string>();
    const seen = new Map<string, number>();
    proposals.forEach((c, i) => {
      const key = `${normaliseCompany(c.company)}|${[...new Set(c.angle.toLowerCase().split(/\W+/))].sort().join(' ')}`;
      if (seen.has(key)) reasons.set(i, `Repeats candidate ${seen.get(key)! + 1} in this batch`);
      else seen.set(key, i);
    });
    const ambiguous: { index: number; past: { company: string; angle: string } }[] = [];
    proposals.forEach((c, i) => {
      if (reasons.has(i)) return;
      for (const past of input.pastTopics) {
        if (normaliseCompany(past.company) !== normaliseCompany(c.company)) continue;
        if (
          overlap(`${c.angle} ${c.decisiveMoment}`, past.angle) >=
          input.dedupe.angleOverlapThreshold
        ) {
          reasons.set(i, `Duplicates a past episode: ${past.company}, ${past.angle}`);
          return;
        }
        ambiguous.push({ index: i, past });
      }
    });
    if (ambiguous.length > 0) {
      const answer = await providers.llm.completeJson(
        dedupeAnswerSchema,
        [
          {
            role: 'user',
            content: withInput(DEDUPE_INSTRUCTIONS, {
              pairs: ambiguous.map(({ index, past }) => ({
                index,
                candidate: pick(proposals[index]!),
                past,
              })),
            }),
          },
        ],
        llmOptions(config, 'topic.dedupe', { system: DEDUPE_SYSTEM }),
      );
      for (const r of answer.data.results) {
        const pair = ambiguous.find((a) => a.index === r.index);
        if (pair && r.sameStory && !reasons.has(r.index)) {
          reasons.set(
            r.index,
            `Same story as a past episode: ${pair.past.company}, ${pair.past.angle} (${r.reason})`,
          );
        }
      }
    }

    // One transaction: an interrupted attempt leaves no half-written candidates in use.
    const rows = await db.$transaction(
      proposals.map((c, i) =>
        db.topicCandidate.create({
          data: {
            company: c.company,
            angle: c.angle,
            decisiveMoment: c.decisionYear
              ? `${c.decisiveMoment} (${c.decisionYear})`
              : c.decisiveMoment,
            logline: c.logline,
            ticker: c.ticker,
            status: reasons.has(i) ? 'rejected' : 'candidate',
            rejectReason: reasons.get(i) ?? null,
            stageRunId: ctx.runId,
            episodeId: ctx.episodeId,
          },
        }),
      ),
    );
    logger.info({ proposed: rows.length, rejected: reasons.size }, 'topic candidates proposed');
    return {
      candidates: rows.map((row, i) => ({
        id: row.id,
        company: row.company,
        angle: row.angle,
        decisiveMoment: row.decisiveMoment,
        decisionYear: proposals[i]!.decisionYear,
        logline: row.logline,
        ticker: row.ticker,
        status: row.status === 'rejected' ? ('rejected' as const) : ('candidate' as const),
        rejectReason: row.rejectReason,
      })),
    };
  },
});

function pick(c: Proposal) {
  return { company: c.company, angle: c.angle, decisiveMoment: c.decisiveMoment };
}
