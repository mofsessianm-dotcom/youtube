import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { createPipelineQueue, findRepoRoot } from "@tbbe/core";
import { createDb, sql } from "@tbbe/db";
import { runMigrations } from "@tbbe/db/migrate";

export const repoRoot = findRepoRoot();

// Integration tests never touch your dev database: they use a separate database and Redis db.
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://tbbe:tbbe@127.0.0.1:5432/tbbe_test";
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6379/15";

/** Creates the test database if it doesn't exist yet. */
export async function ensureTestDatabase(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL);
  const name = url.pathname.slice(1);
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Unsafe test database name: ${name}`);
  url.pathname = "/postgres";
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query("select 1 from pg_database where datname = $1", [name]);
    if (!rowCount) await client.query(`create database ${name}`);
  } finally {
    await client.end();
  }
}

export async function resetTestState() {
  await ensureTestDatabase();
  const { db, close } = createDb(TEST_DATABASE_URL, { max: 4 });
  await runMigrations(db);
  await db.execute(
    sql`truncate table claim_excerpts, claims, script_versions, excerpts, sources, approvals, cost_entries, stage_runs, topic_candidates, assets, episodes cascade`,
  );
  const queue = createPipelineQueue(TEST_REDIS_URL);
  await queue.obliterate({ force: true });
  const storageRoot = await mkdtemp(join(tmpdir(), "tbbe-test-storage-"));
  return { db, close, queue, storageRoot };
}

export function workerEnv(storageRoot: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: TEST_REDIS_URL,
    STORAGE_ROOT: storageRoot,
    PROVIDERS: "mock",
    LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? "warn",
    INCLUDE_TEST_STAGES: "1",
    ADMIN_PORT: "0",
    WORKER_CONCURRENCY: "2",
    // Short lock so a killed worker's job is detected as stalled within seconds.
    WORKER_LOCK_DURATION_MS: "3000",
    WORKER_STALLED_INTERVAL_MS: "1000",
    RETRY_BASE_DELAY_MS: "200",
  };
}

export interface SpawnedWorker {
  child: ChildProcess;
  output: () => string;
  exited: Promise<number | null>;
}

/** Runs the real worker entry point as a separate process, so it can be killed like a crash. */
export function spawnWorker(env: NodeJS.ProcessEnv): SpawnedWorker {
  const child = spawn(process.execPath, ["--import", "tsx", "apps/worker/src/main.ts"], {
    cwd: repoRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", (d) => (output += d));
  child.stderr?.on("data", (d) => (output += d));
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, output: () => output, exited };
}

export async function waitFor<T>(
  description: string,
  check: () => Promise<T | undefined | null | false>,
  { timeoutMs = 60_000, intervalMs = 250 } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${description}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
