/**
 * `pnpm live:smoke`: checks your live keys with one tiny call to each service, before the
 * first live episode. Needs PROVIDERS=live, ANTHROPIC_API_KEY, YOUTUBE_API_KEY and
 * SEC_USER_AGENT in .env.
 *
 *   Claude   one Haiku call, ~20 tokens in and at most 16 out (about $0.00001)
 *   YouTube  videos.list for one video: 1 unit of the 10,000-unit daily pool
 *   EDGAR    the ticker list and one company's submissions: free, checks your User-Agent
 *
 * The paid calls go through the budget guard and are recorded on a "live-smoke-*" episode.
 */
import { loadEnv, loggerFromEnv } from '@tbbe/core';
import { createOrchestrator, runLiveSmoke } from '@tbbe/worker';

const env = loadEnv();
if (env.PROVIDERS !== 'live') {
  console.error('live:smoke checks the live APIs: set PROVIDERS=live in .env first.');
  process.exit(1);
}
const orchestrator = createOrchestrator(env, {
  logger: loggerFromEnv({ ...env, LOG_LEVEL: 'warn' }),
});
try {
  // "Me at the zoo", the first video on YouTube (public and stable), and Apple on EDGAR.
  const smoke = await runLiveSmoke(orchestrator, { videoId: 'jNQXAC9IVRw', ticker: 'AAPL' });
  for (const r of smoke.results) {
    console.log(`${r.ok ? '✓' : '✗'} ${r.service.padEnd(8)} ${r.detail}`);
  }
  const url = `http://${env.WEB_HOST}:${env.WEB_PORT}/episodes/${smoke.episodeId}`;
  console.log(`\nRecorded $${smoke.spentUsd.toFixed(6)} on ${smoke.slug}: ${url}`);
  if (smoke.results.some((r) => !r.ok)) process.exitCode = 1;
} finally {
  await orchestrator.close();
}
