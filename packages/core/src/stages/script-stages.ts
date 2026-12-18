import { z } from 'zod';
import { writingSchema } from '../config/m1';
import {
  DRAFT_INSTRUCTIONS,
  draftSystem,
  repairInstructions,
  REVISE_SYSTEM,
  reviseInstructions,
} from '../prompts/script';
import { checkClaims } from '../script/check';
import { lintScript } from '../script/lint';
import { normaliseScript } from '../script/normalise';
import { type ScriptBody, type ScriptWire, scriptWireSchema } from '../script/schema';
import { type EvidenceExcerpt, loadEvidence, loadScript, saveScriptVersion } from '../script/store';
import { withInput } from '../util';
import { pickedTopicSchema } from './gate-topic';
import { llmOptions } from './llm';
import { researchCollectOutputSchema } from './research-collect';
import { researchPlanOutputSchema, researchQuestionSchema } from './research-plan';
import { defineStage } from './types';

function evidenceForModel(evidence: EvidenceExcerpt[]) {
  return evidence.map((e) => ({
    id: e.alias,
    text: e.text,
    locator: e.locator,
    source: {
      title: e.source.title,
      publisher: e.source.publisher,
      tier: e.source.tier,
      kind: e.source.kind,
      published: e.source.publishedAt,
    },
  }));
}

/** A stored body as the model sees it: excerpt database ids swapped for aliases. */
function toWire(body: ScriptBody, evidence: EvidenceExcerpt[]): ScriptWire {
  const alias = new Map(evidence.map((e) => [e.id, e.alias]));
  return {
    workingTitle: body.workingTitle,
    beats: body.beats,
    claims: body.claims.map((c) => ({
      ...c,
      excerptIds: c.excerptIds.map((id) => alias.get(id) ?? id),
    })),
    pronunciations: body.pronunciations,
  };
}

const refsOf = (evidence: EvidenceExcerpt[]) =>
  evidence.map((e) => ({ alias: e.alias, excerptId: e.id, tier: e.source.tier }));

// ---------- script.draft ----------

export const scriptDraftOutputSchema = z.object({
  scriptVersionId: z.string(),
  version: z.number().int(),
  wordCount: z.number().int(),
  claims: z.number().int(),
  repaired: z.boolean(),
});

export const scriptDraft = defineStage({
  name: 'script.draft',
  version: 1,
  milestone: 1,
  paid: true,
  inputSchema: z.object({
    topic: pickedTopicSchema,
    questions: z.array(researchQuestionSchema),
    sourceIds: z.array(z.string()).min(1),
    targetMinutes: z.number().int().positive(),
    writing: writingSchema,
  }),
  outputSchema: scriptDraftOutputSchema,
  resolveInput: (ctx) => {
    const plan = researchPlanOutputSchema.parse(ctx.outputs.get('research.plan'));
    const collected = researchCollectOutputSchema.parse(ctx.outputs.get('research.collect'));
    return {
      topic: plan.topic,
      questions: plan.questions,
      sourceIds: collected.sourceIds,
      targetMinutes: ctx.episode.targetMinutes,
      writing: ctx.config.writing,
    };
  },
  async run(ctx) {
    const { input, providers, config, db, logger } = ctx;
    const w = input.writing;
    const evidence = await loadEvidence(db, input.sourceIds);
    const system = draftSystem(
      w.words,
      w.wordsPerMinute,
      w.coldOpenMaxSeconds,
      w.revealEverySeconds,
    );
    const options = llmOptions(config, 'script.draft', { system });
    const excerpts = evidenceForModel(evidence);
    const first = await providers.llm.completeJson(
      scriptWireSchema,
      [
        {
          role: 'user',
          content: withInput(DRAFT_INSTRUCTIONS, {
            topic: {
              company: input.topic.company,
              angle: input.topic.angle,
              decisiveMoment: input.topic.decisiveMoment,
              logline: input.topic.logline,
            },
            targetMinutes: input.targetMinutes,
            questions: input.questions,
            excerpts,
          }),
        },
      ],
      options,
    );
    let result = normaliseScript(first.data, refsOf(evidence), w);
    let repaired = false;
    if (!result.body || result.issues.length > 0) {
      logger.info({ issues: result.issues }, 'draft has problems: asking for one repair');
      const second = await providers.llm.completeJson(
        scriptWireSchema,
        [
          {
            role: 'user',
            content: withInput(repairInstructions(result.issues), { script: first.data, excerpts }),
          },
        ],
        options,
      );
      result = normaliseScript(second.data, refsOf(evidence), w);
      repaired = true;
    }
    if (!result.body) {
      throw new Error(
        `script.draft: the draft is still invalid after a repair: ${result.issues.join(' ')}`,
      );
    }
    if (result.issues.length)
      logger.warn({ issues: result.issues }, 'draft saved with remaining problems');
    const saved = await saveScriptVersion(db, {
      episodeId: ctx.episodeId,
      body: result.body,
      author: 'ai',
      stageRunId: ctx.runId,
      parentVersionId: null,
      wordsPerMinute: w.wordsPerMinute,
    });
    const stored = await loadScript(db, saved.id);
    return {
      scriptVersionId: saved.id,
      version: saved.version,
      wordCount: stored.version.wordCount,
      claims: stored.claims.length,
      repaired,
    };
  },
});

// ---------- script.factcheck ----------

export const scriptFactcheckOutputSchema = z.object({
  scriptVersionId: z.string(),
  checked: z.number().int(),
  reused: z.number().int(),
  prechecked: z.number().int(),
  verdicts: z.object({
    supported: z.number().int(),
    partial: z.number().int(),
    contradicted: z.number().int(),
    insufficient: z.number().int(),
  }),
});

export const scriptFactcheck = defineStage({
  name: 'script.factcheck',
  version: 1,
  milestone: 1,
  paid: true,
  inputSchema: z.object({ scriptVersionId: z.string() }),
  outputSchema: scriptFactcheckOutputSchema,
  /** The draft, or your newest saved edit if there is one. */
  resolveInput: async (ctx) => {
    const draft = scriptDraftOutputSchema.parse(ctx.outputs.get('script.draft'));
    const edit = await ctx.db.scriptVersion.findFirst({
      where: { episodeId: ctx.episode.id, author: 'human', version: { gt: draft.version } },
      orderBy: { version: 'desc' },
      select: { id: true },
    });
    return { scriptVersionId: edit?.id ?? draft.scriptVersionId };
  },
  async run(ctx) {
    const summary = await checkClaims({
      db: ctx.db,
      llm: ctx.providers.llm,
      config: ctx.config,
      logger: ctx.logger,
      episodeId: ctx.episodeId,
      scriptVersionId: ctx.input.scriptVersionId,
    });
    return { scriptVersionId: ctx.input.scriptVersionId, ...summary };
  },
});

// ---------- script.revise ----------

export const scriptReviseOutputSchema = z.object({
  scriptVersionId: z.string(),
  rounds: z.number().int(),
  unresolved: z.array(z.string()),
  appliedNotes: z.array(z.string()),
});

const MAX_REVISE_ROUNDS = 2;

export const scriptRevise = defineStage({
  name: 'script.revise',
  version: 1,
  milestone: 1,
  paid: true,
  inputSchema: z.object({
    scriptVersionId: z.string(),
    sourceIds: z.array(z.string()),
    notes: z.array(z.object({ approvalId: z.string(), notes: z.string() })),
    writing: writingSchema,
  }),
  outputSchema: scriptReviseOutputSchema,
  /** The checked version, plus any "request changes" notes made since it was written. */
  resolveInput: async (ctx) => {
    const checked = scriptFactcheckOutputSchema.parse(ctx.outputs.get('script.factcheck'));
    const collected = researchCollectOutputSchema.parse(ctx.outputs.get('research.collect'));
    const version = await ctx.db.scriptVersion.findUniqueOrThrow({
      where: { id: checked.scriptVersionId },
      select: { createdAt: true },
    });
    const notes = await ctx.db.approval.findMany({
      where: {
        episodeId: ctx.episode.id,
        gate: 'script',
        decision: 'changes_requested',
        decidedAt: { gt: version.createdAt },
      },
      orderBy: { decidedAt: 'asc' },
    });
    return {
      scriptVersionId: checked.scriptVersionId,
      sourceIds: collected.sourceIds,
      notes: notes.map((n) => ({ approvalId: n.id, notes: n.notes ?? '' })),
      writing: ctx.config.writing,
    };
  },
  async run(ctx) {
    const { input, providers, config, db, logger } = ctx;
    let current = await loadScript(db, input.scriptVersionId);
    const humanEdit = current.version.author === 'human';
    let notes = input.notes;
    let rounds = 0;
    const evidence = await loadEvidence(db, input.sourceIds);
    for (let round = 1; round <= MAX_REVISE_ROUNDS; round++) {
      const failed = current.claims.filter((c) => c.verdict !== 'supported');
      if (failed.length === 0 && notes.length === 0) break;
      // Your own edits are never rewritten unless you request changes.
      if (humanEdit && notes.length === 0) break;
      const answer = await providers.llm.completeJson(
        scriptWireSchema,
        [
          {
            role: 'user',
            content: withInput(reviseInstructions(input.writing.words), {
              script: toWire(current.body, evidence),
              failedClaims: failed.map((c) => ({
                id: c.key,
                text: c.text,
                type: c.type,
                verdict: c.verdict,
                note: c.verifierNote,
                suggestedCorrection: c.suggestedCorrection,
              })),
              editorNotes: notes.map((n) => n.notes),
              excerpts: evidenceForModel(evidence),
            }),
          },
        ],
        llmOptions(config, 'script.revise', { system: REVISE_SYSTEM }),
      );
      const result = normaliseScript(answer.data, refsOf(evidence), input.writing);
      if (!result.body)
        throw new Error(`script.revise: the revision is invalid: ${result.issues.join(' ')}`);
      const saved = await saveScriptVersion(db, {
        episodeId: ctx.episodeId,
        body: result.body,
        author: 'ai',
        stageRunId: ctx.runId,
        parentVersionId: current.version.id,
        wordsPerMinute: input.writing.wordsPerMinute,
      });
      await checkClaims({
        db,
        llm: providers.llm,
        config,
        logger,
        episodeId: ctx.episodeId,
        scriptVersionId: saved.id,
      });
      current = await loadScript(db, saved.id);
      notes = [];
      rounds = round;
    }
    const unresolved = current.claims.filter((c) => c.verdict !== 'supported').map((c) => c.key);
    if (unresolved.length) logger.warn({ unresolved }, 'claims still unsupported after revising');
    return {
      scriptVersionId: current.version.id,
      rounds,
      unresolved,
      appliedNotes: rounds > 0 ? input.notes.map((n) => n.approvalId) : [],
    };
  },
});

// ---------- script.lint ----------

const lintIssueSchema = z.object({
  rule: z.string(),
  message: z.string(),
  paragraphId: z.string().optional(),
  claimId: z.string().optional(),
});

export const scriptLintOutputSchema = z.object({
  scriptVersionId: z.string(),
  passed: z.boolean(),
  wordCount: z.number().int(),
  estimatedSeconds: z.number().int(),
  coldOpenSeconds: z.number().int(),
  failures: z.array(lintIssueSchema),
  warnings: z.array(lintIssueSchema),
});
export type ScriptLintOutput = z.infer<typeof scriptLintOutputSchema>;

/** Deterministic checks. Failures don't stop the episode: they show at the gate, which won't approve. */
export const scriptLint = defineStage({
  name: 'script.lint',
  version: 1,
  milestone: 1,
  inputSchema: z.object({ scriptVersionId: z.string(), writing: writingSchema }),
  outputSchema: scriptLintOutputSchema,
  resolveInput: (ctx) => ({
    scriptVersionId: scriptReviseOutputSchema.parse(ctx.outputs.get('script.revise'))
      .scriptVersionId,
    writing: ctx.config.writing,
  }),
  async run(ctx) {
    const script = await loadScript(ctx.db, ctx.input.scriptVersionId);
    const verdicts = new Map(script.claims.map((c) => [c.key, c.verdict]));
    const report = lintScript(script.body, verdicts, ctx.input.writing);
    ctx.logger.info({ passed: report.passed, failures: report.failures.length }, 'script linted');
    return { scriptVersionId: ctx.input.scriptVersionId, ...report };
  },
});

// ---------- gate.script ----------

export const scriptApprovalSchema = z.object({ scriptVersionId: z.string() });

export const gateScript = defineStage({
  name: 'gate.script',
  version: 1,
  milestone: 1,
  isGate: true,
  inputSchema: scriptLintOutputSchema,
  outputSchema: scriptApprovalSchema,
  decide(input) {
    if (!input.passed) {
      throw new Error(
        'The script can only be approved once lint passes: edit it or request changes first.',
      );
    }
    return { scriptVersionId: input.scriptVersionId };
  },
  async onDecision({ db, episodeId, decision, input }) {
    if (decision === 'approved') {
      await db.$transaction([
        db.scriptVersion.update({
          where: { id: input.scriptVersionId },
          data: { status: 'approved' },
        }),
        db.episode.update({
          where: { id: episodeId },
          data: { approvedScriptVersionId: input.scriptVersionId },
        }),
      ]);
    } else if (decision === 'rejected') {
      await db.scriptVersion.update({
        where: { id: input.scriptVersionId },
        data: { status: 'rejected' },
      });
    }
  },
  run: () => Promise.reject(new Error('gate.script is a gate: it is decided, not run')),
});
