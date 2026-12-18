import { saveScriptEdit, scriptEditSchema } from '@tbbe/core';
import { action, readJson } from '../../../../../lib/api';
import { services } from '../../../../../lib/server';

export const dynamic = 'force-dynamic';

/**
 * Saves your edit of the script waiting for approval as a new version. The fact-check runs
 * again for changed claims only, then lint, and the episode stops at the gate again.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return action(async () => {
    const { id } = await params;
    const edit = scriptEditSchema.parse(await readJson(request));
    const { db, engine, config } = services();
    const saved = await saveScriptEdit({ db, engine, writing: config.writing }, id, edit);
    return { saved };
  });
}
