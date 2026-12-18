/**
 * Idempotent seed: one selftest episode in the `created` state so a fresh dashboard isn't
 * empty. Start it with `pnpm demo:m0`, or leave it.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createDb } from '../src/index';

const rootEnv = path.resolve(import.meta.dirname, '../../../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');

const db = createDb(url, { max: 1 });
try {
  const episode = await db.episode.upsert({
    where: { slug: 'selftest-sample' },
    update: {},
    create: {
      slug: 'selftest-sample',
      workingTitle: 'Selftest sample (engine health check)',
      company: 'Selftest',
      pipeline: 'selftest',
      params: { cDurationMs: 3000, failBOnFirstAttempt: true },
    },
  });
  console.log(`Seeded episode ${episode.slug} (${episode.id}).`);
} finally {
  await db.$disconnect();
}
