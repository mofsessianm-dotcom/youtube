/**
 * `pnpm run doctor`: checks the local machine has what the pipeline needs and prints what is
 * missing. (Plain `pnpm doctor` runs pnpm's own built-in command instead.)
 * Milestone 0 checks Node, pnpm, Docker, Postgres, Redis, storage and the env.
 * Later milestones add Python, uv, FFmpeg and the Remotion browser.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Redis } from 'ioredis';
import pg from 'pg';
import { type Env, loadEnv, resolveFromRoot } from '@tbbe/core';

type Level = 'ok' | 'warn' | 'fail';
const results: { level: Level; name: string; detail: string }[] = [];
const report = (level: Level, name: string, detail: string) =>
  results.push({ level, name, detail });

function commandVersion(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function checkNode() {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  const ok = major > 22 || (major === 22 && minor >= 12);
  report(
    ok ? 'ok' : 'fail',
    'Node',
    ok ? `v${process.versions.node}` : `v${process.versions.node}; need 22.12 or newer`,
  );
}

function checkPnpm() {
  const v = commandVersion('pnpm', ['--version']);
  report(v ? 'ok' : 'fail', 'pnpm', v ?? 'not found; install with `npm install -g pnpm`');
}

function checkDocker() {
  const cli = commandVersion('docker', ['--version']);
  if (!cli)
    return report(
      'warn',
      'Docker',
      'not found; needed for `docker compose up -d` (Postgres, Redis)',
    );
  const daemon = commandVersion('docker', ['info', '--format', '{{.ServerVersion}}']);
  report(
    daemon ? 'ok' : 'warn',
    'Docker',
    daemon ? `daemon ${daemon}` : 'CLI found but the daemon is not running',
  );
}

async function checkPostgres(env: Env) {
  const client = new pg.Client({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 3000,
  });
  try {
    await client.connect();
    const { rows } = await client.query<{ v: string }>(
      "SELECT current_setting('server_version') AS v",
    );
    report('ok', 'Postgres', `reachable, version ${rows[0]?.v ?? '?'}`);
    const migrations = await client
      .query<{ n: string }>(
        'SELECT count(*)::text AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL',
      )
      .catch(() => null);
    if (!migrations) report('warn', 'Migrations', 'none applied; run `pnpm db:migrate`');
    else report('ok', 'Migrations', `${migrations.rows[0]?.n ?? 0} applied`);
  } catch (e) {
    report(
      'fail',
      'Postgres',
      `cannot connect (${(e as Error).message}); run \`docker compose up -d\``,
    );
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function checkRedis(env: Env) {
  const redis = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    connectTimeout: 3000,
    maxRetriesPerRequest: 1,
  });
  redis.on('error', () => undefined);
  try {
    await redis.connect();
    const info = await redis.info('server');
    const version = /redis_version:(\S+)/.exec(info)?.[1] ?? '?';
    report('ok', 'Redis', `reachable, version ${version}`);
    const policy = (await redis.config('GET', 'maxmemory-policy')) as string[];
    const value = policy[1];
    report(
      value === 'noeviction' ? 'ok' : 'fail',
      'Redis eviction',
      value === 'noeviction' ? 'noeviction' : `${value}; BullMQ needs maxmemory-policy noeviction`,
    );
  } catch (e) {
    report(
      'fail',
      'Redis',
      `cannot connect (${(e as Error).message}); run \`docker compose up -d\``,
    );
  } finally {
    redis.disconnect();
  }
}

function checkStorage(env: Env) {
  const dir = resolveFromRoot(env.DATA_DIR);
  try {
    mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.doctor-${process.pid}`);
    writeFileSync(probe, 'ok');
    rmSync(probe);
    report('ok', 'Storage', `${dir} is writable`);
  } catch (e) {
    report('fail', 'Storage', `${dir} is not writable (${(e as Error).message})`);
  }
}

async function main() {
  checkNode();
  checkPnpm();
  checkDocker();
  let env: Env | null = null;
  try {
    env = loadEnv();
    report(
      'ok',
      'Env',
      `valid (PROVIDERS=${env.PROVIDERS}, dashboard on ${env.WEB_HOST}:${env.WEB_PORT})`,
    );
  } catch (e) {
    report('fail', 'Env', (e as Error).message);
  }
  if (env) {
    await checkPostgres(env);
    await checkRedis(env);
    checkStorage(env);
  }
  const icon: Record<Level, string> = { ok: '✓', warn: '!', fail: '✗' };
  for (const r of results) console.log(`${icon[r.level]} ${r.name.padEnd(16)} ${r.detail}`);
  const failed = results.filter((r) => r.level === 'fail').length;
  console.log(failed ? `\n${failed} problem(s) to fix.` : '\nAll required checks passed.');
  process.exitCode = failed ? 1 : 0;
}

await main();
