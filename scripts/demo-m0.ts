/**
 * `pnpm demo:m0`: creates and starts the two milestone 0 demo episodes. Run the dashboard
 * (`pnpm dev:web`) and the worker (`pnpm dev:worker`) first.
 *
 *   selftest-ok-*      cap $10: A (paid mock call) → B (fails once, retries) → C (runs ~20 s:
 *                      kill the worker with `pnpm demo:kill-worker` while it runs, then restart it)
 *   selftest-budget-*  cap $0.01: pauses at A with paused_budget before spending anything
 *
 * Options: --c-seconds=N (default 20)
 */
import { loadEnv, loggerFromEnv } from '@tbbe/core';
import { createOrchestrator } from '@tbbe/worker';

const env = loadEnv();
const cSeconds = Number(/--c-seconds=(\d+)/.exec(process.argv.join(' '))?.[1] ?? 20);
const orchestrator = createOrchestrator(env, {
  logger: loggerFromEnv({ ...env, LOG_LEVEL: 'warn' }),
});
const stamp = new Date().toISOString().replace(/\D/g, '').slice(4, 14);
const { engine } = orchestrator;

try {
  const ok = await engine.createEpisode({
    slug: `selftest-ok-${stamp}`,
    workingTitle: 'Selftest: A → B → C with a retry and a crash',
    company: 'Selftest',
    pipeline: 'selftest',
    costCapUsd: 10,
    params: { failBOnFirstAttempt: true, cDurationMs: cSeconds * 1000, label: `ok-${stamp}` },
  });
  const budget = await engine.createEpisode({
    slug: `selftest-budget-${stamp}`,
    workingTitle: 'Selftest: $0.01 cap pauses before spending',
    company: 'Selftest',
    pipeline: 'selftest',
    costCapUsd: 0.01,
    params: { failBOnFirstAttempt: false, cDurationMs: 1000, label: `budget-${stamp}` },
  });
  await engine.startEpisode(ok.id);
  await engine.startEpisode(budget.id);
  const base = `http://${env.WEB_HOST}:${env.WEB_PORT}`;
  console.log(`Started two selftest episodes.

  ${ok.slug}
    ${base}/episodes/${ok.id}
    Watch B fail once and retry. While selftest.c is running (about ${cSeconds} s), run
    \`pnpm demo:kill-worker\`, then start the worker again with \`pnpm dev:worker\`.
    Only C re-runs; A and B show as reused, and there is still exactly one cost entry.

  ${budget.slug}
    ${base}/episodes/${budget.id}
    Pauses at selftest.a with paused_budget: the call's estimate is over the $0.01 cap,
    so nothing is spent.

  Episodes: ${base}/episodes    Queues: ${base}/admin/queues`);
} finally {
  await orchestrator.close();
}
