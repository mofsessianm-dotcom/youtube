import { z } from 'zod';
import { action, readJson } from '../../../../../lib/api';
import { services } from '../../../../../lib/server';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ costCapUsd: z.number().positive().max(100).optional() });

/** Resumes a paused (budget, quota) or failed episode, optionally raising its cost cap first. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return action(async () => {
    const { id } = await params;
    const body = bodySchema.parse(await readJson(request));
    const { engine } = services();
    if (body.costCapUsd) await engine.setCostCap(id, body.costCapUsd);
    const result = await engine.resume(id);
    return { result };
  });
}
