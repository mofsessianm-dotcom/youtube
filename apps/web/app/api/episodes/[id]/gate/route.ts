import { z } from 'zod';
import { action, readJson } from '../../../../../lib/api';
import { services } from '../../../../../lib/server';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  gate: z.enum(['gate.topic', 'gate.script']),
  decision: z.enum(['approved', 'changes_requested', 'rejected']),
  notes: z.string().max(5000).optional(),
  payload: z.unknown().optional(),
});

/** Records your decision at a gate (pick a topic, approve or reject, request changes). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return action(async () => {
    const { id } = await params;
    const body = bodySchema.parse(await readJson(request));
    await services().engine.decideGate({
      episodeId: id,
      gate: body.gate,
      decision: body.decision,
      ...(body.notes?.trim() ? { notes: body.notes.trim() } : {}),
      ...(body.payload !== undefined ? { payload: body.payload } : {}),
    });
    return {};
  });
}
