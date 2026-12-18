import type { Db } from '@tbbe/db';
import { z } from 'zod';
import type { PipelineEngine } from '../engine/engine';
import type { WritingConfig } from '../config/m1';
import { scriptBodySchema } from './schema';
import { loadScript, saveScriptVersion } from './store';
import { countWords, markersIn, secondsFor } from './text';

export const scriptEditSchema = z.object({
  basedOnVersionId: z.string(),
  paragraphs: z.array(z.object({ id: z.string(), text: z.string().trim().min(1) })),
  claims: z.array(z.object({ id: z.string(), text: z.string().trim().min(1) })),
});
export type ScriptEdit = z.infer<typeof scriptEditSchema>;

export class ScriptEditError extends Error {
  override name = 'ScriptEditError';
}

/**
 * Saves your edit of the script waiting at gate.script as a new human ScriptVersion, then
 * re-walks the episode: fact-check runs again (unchanged claims reuse their verdicts), then
 * lint, and the episode stops at the gate with the new version.
 */
export async function saveScriptEdit(
  deps: { db: Db; engine: PipelineEngine; writing: WritingConfig },
  episodeId: string,
  edit: ScriptEdit,
): Promise<{ scriptVersionId: string; version: number } | null> {
  const { db, engine, writing } = deps;
  const episode = await db.episode.findUniqueOrThrow({ where: { id: episodeId } });
  if (episode.status !== 'awaiting_script_approval') {
    throw new ScriptEditError('The script can be edited only while it waits for your approval.');
  }
  const current = await loadScript(db, edit.basedOnVersionId);
  if (current.version.episodeId !== episodeId)
    throw new ScriptEditError('That version belongs to another episode.');
  const latest = await db.scriptVersion.findFirst({
    where: { episodeId },
    orderBy: { version: 'desc' },
    select: { id: true },
  });
  if (latest?.id !== edit.basedOnVersionId) {
    throw new ScriptEditError(
      'The script changed since you opened it: reload the page and edit again.',
    );
  }

  const paragraphText = new Map(edit.paragraphs.map((p) => [p.id, p.text]));
  const claimText = new Map(edit.claims.map((c) => [c.id, c.text]));
  const beats = current.body.beats.map((beat) => ({
    ...beat,
    paragraphs: beat.paragraphs.map((p) => {
      const text = paragraphText.get(p.id) ?? p.text;
      return { ...p, text, estSeconds: secondsFor(countWords(text), writing.wordsPerMinute) };
    }),
  }));
  const cited = new Set(beats.flatMap((b) => b.paragraphs.flatMap((p) => markersIn(p.text))));
  const known = new Set(current.body.claims.map((c) => c.id));
  const unknown = [...cited].filter((m) => !known.has(m));
  if (unknown.length) {
    throw new ScriptEditError(
      `The edit cites claims that don't exist: ${unknown.map((m) => `[[c:${m}]]`).join(', ')}. New facts need research first.`,
    );
  }
  const claims = current.body.claims
    .filter((c) => cited.has(c.id))
    .map((c) => ({ ...c, text: claimText.get(c.id) ?? c.text }));
  const body = scriptBodySchema.parse({ ...current.body, beats, claims });
  if (JSON.stringify(body) === JSON.stringify(current.body)) return null;

  const saved = await saveScriptVersion(db, {
    episodeId,
    body,
    author: 'human',
    stageRunId: null,
    parentVersionId: current.version.id,
    wordsPerMinute: writing.wordsPerMinute,
  });
  // The waiting approval was for the old version; the walk stops at the gate again for this one.
  await db.stageRun.updateMany({
    where: { episodeId, stage: 'gate.script', status: 'awaiting_approval' },
    data: { status: 'canceled', finishedAt: new Date() },
  });
  await engine.advance(episodeId);
  return { scriptVersionId: saved.id, version: saved.version };
}
