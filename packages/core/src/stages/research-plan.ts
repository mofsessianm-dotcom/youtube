import { z } from 'zod';
import { BEAT_IDS } from '../config/m1';
import { PLAN_INSTRUCTIONS, PLAN_SYSTEM } from '../prompts/research';
import { withInput } from '../util';
import { pickedTopicSchema } from './gate-topic';
import { llmOptions } from './llm';
import { defineStage } from './types';

const SOURCE_KINDS = [
  'sec_filing',
  'court_record',
  'company_statement',
  'official_data',
  'trade_press',
  'news',
  'other',
] as const;

const wireSchema = z.object({
  questions: z.array(z.object({ beat: z.enum(BEAT_IDS), question: z.string() })),
  primarySources: z.array(
    z.object({ kind: z.enum(SOURCE_KINDS), description: z.string(), searchHint: z.string() }),
  ),
  companyDomains: z.array(z.string()),
});

export const researchQuestionSchema = z.object({
  id: z.string(),
  beat: z.enum(BEAT_IDS),
  question: z.string().min(5),
});

export const researchPlanOutputSchema = z.object({
  topic: pickedTopicSchema,
  questions: z.array(researchQuestionSchema).min(8).max(15),
  primarySources: z.array(
    z.object({ kind: z.enum(SOURCE_KINDS), description: z.string(), searchHint: z.string() }),
  ),
  companyDomains: z.array(z.string()),
});
export type ResearchPlan = z.infer<typeof researchPlanOutputSchema>;

/** Bare host from "https://www.example.com/x" or "example.com". */
function domainOf(value: string): string | null {
  const v = value.trim().toLowerCase();
  if (!v) return null;
  try {
    return new URL(v.includes('://') ? v : `https://${v}`).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

export const researchPlan = defineStage({
  name: 'research.plan',
  version: 1,
  milestone: 1,
  paid: true,
  inputSchema: z.object({ topic: pickedTopicSchema }),
  outputSchema: researchPlanOutputSchema,
  resolveInput: (ctx) => ({ topic: pickedTopicSchema.parse(ctx.outputs.get('gate.topic')) }),
  async run(ctx) {
    const { topic } = ctx.input;
    const plan = await ctx.providers.llm.completeJson(
      wireSchema,
      [
        {
          role: 'user',
          content: withInput(PLAN_INSTRUCTIONS, {
            company: topic.company,
            angle: topic.angle,
            decisiveMoment: topic.decisiveMoment,
            logline: topic.logline,
            ticker: topic.ticker,
            secCik: topic.cik,
          }),
        },
      ],
      llmOptions(ctx.config, 'research.plan', { system: PLAN_SYSTEM }),
    );
    const questions = plan.data.questions
      .filter((q) => q.question.trim().length >= 5)
      .slice(0, 15)
      .map((q, i) => ({ id: `q${i + 1}`, beat: q.beat, question: q.question.trim() }));
    if (questions.length < 8) {
      throw new Error(`research.plan: only ${questions.length} usable research questions`);
    }
    const companyDomains = [
      ...new Set(plan.data.companyDomains.map(domainOf).filter((d): d is string => Boolean(d))),
    ];
    ctx.logger.info({ questions: questions.length }, 'research planned');
    return { topic, questions, primarySources: plan.data.primarySources, companyDomains };
  },
});
