import { randomUUID } from 'node:crypto';
import type { Db } from '@tbbe/db';
import { scriptBodySchema, type ScriptBody } from './schema';
import { claimCheckKey, scriptWordCount, secondsFor } from './text';

export interface EvidenceExcerpt {
  alias: string;
  id: string;
  text: string;
  locator: string;
  source: {
    id: string;
    url: string;
    title: string;
    publisher: string | null;
    kind: string;
    tier: number;
    publishedAt: string | null;
  };
}

/** The excerpts a script may cite, with short aliases (e1, e2, ...) in a stable order. */
export async function loadEvidence(db: Db, sourceIds: string[]): Promise<EvidenceExcerpt[]> {
  const sources = await db.source.findMany({
    where: { id: { in: sourceIds } },
    include: { excerpts: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
  });
  const order = new Map(sourceIds.map((id, i) => [id, i]));
  sources.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  let n = 0;
  return sources.flatMap((s) =>
    s.excerpts.map((e) => ({
      alias: `e${++n}`,
      id: e.id,
      text: e.text,
      locator: e.locator,
      source: {
        id: s.id,
        url: s.url,
        title: s.title,
        publisher: s.publisher,
        kind: s.kind,
        tier: s.tier,
        publishedAt: s.publishedAt?.toISOString().slice(0, 10) ?? null,
      },
    })),
  );
}

/** Saves a ScriptVersion with its claims and excerpt links in one transaction. */
export async function saveScriptVersion(
  db: Db,
  params: {
    episodeId: string;
    body: ScriptBody;
    author: 'ai' | 'human';
    stageRunId: string | null;
    parentVersionId: string | null;
    wordsPerMinute: number;
  },
): Promise<{ id: string; version: number }> {
  const excerptIds = [...new Set(params.body.claims.flatMap((c) => c.excerptIds))];
  const excerpts = await db.excerpt.findMany({ where: { id: { in: excerptIds } } });
  const textById = new Map(excerpts.map((e) => [e.id, e.text]));
  const wordCount = scriptWordCount(params.body);
  return db.$transaction(async (tx) => {
    const last = await tx.scriptVersion.findFirst({
      where: { episodeId: params.episodeId },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = (last?.version ?? 0) + 1;
    const row = await tx.scriptVersion.create({
      data: {
        episodeId: params.episodeId,
        version,
        author: params.author,
        body: params.body,
        wordCount,
        estimatedSeconds: secondsFor(wordCount, params.wordsPerMinute),
        stageRunId: params.stageRunId,
        parentVersionId: params.parentVersionId,
      },
    });
    const claims = params.body.claims.map((c) => ({
      id: randomUUID(),
      scriptVersionId: row.id,
      key: c.id,
      text: c.text,
      type: c.type,
      requiredSources: c.type === 'allegation' ? 2 : 1,
      checkKey: claimCheckKey({
        text: c.text,
        type: c.type,
        excerpts: c.excerptIds.map((id) => ({ id, text: textById.get(id) ?? '' })),
      }),
      excerptIds: c.excerptIds,
    }));
    if (claims.length) {
      await tx.claim.createMany({ data: claims.map(({ excerptIds: _e, ...c }) => c) });
      await tx.claimExcerpt.createMany({
        data: claims.flatMap((c) =>
          c.excerptIds.map((excerptId) => ({ claimId: c.id, excerptId })),
        ),
      });
    }
    return { id: row.id, version };
  });
}

export type LoadedClaim = Awaited<ReturnType<typeof loadScript>>['claims'][number];

/** A version with its body, claims, verdicts and each claim's excerpts and sources. */
export async function loadScript(db: Db, scriptVersionId: string) {
  const version = await db.scriptVersion.findUniqueOrThrow({
    where: { id: scriptVersionId },
    include: {
      claims: {
        include: { excerpts: { include: { excerpt: { include: { source: true } } } } },
        orderBy: { key: 'asc' },
      },
    },
  });
  return {
    version,
    body: scriptBodySchema.parse(version.body),
    claims: version.claims.map((c) => ({
      id: c.id,
      key: c.key,
      text: c.text,
      type: c.type,
      requiredSources: c.requiredSources,
      verdict: c.verdict,
      verifierNote: c.verifierNote,
      suggestedCorrection: c.suggestedCorrection,
      checkKey: c.checkKey,
      excerpts: c.excerpts.map(({ excerpt }) => ({
        id: excerpt.id,
        text: excerpt.text,
        locator: excerpt.locator,
        source: excerpt.source,
      })),
    })),
  };
}
