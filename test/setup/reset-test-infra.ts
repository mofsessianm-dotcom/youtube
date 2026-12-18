/**
 * Global setup for the integration and gate suites: wipes and re-migrates the *test* database
 * and flushes the *test* Redis db. Refuses to run against anything that doesn't look like test
 * infrastructure, so a misconfigured env can never wipe development data.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { Redis } from 'ioredis';
import pg from 'pg';
import { testInfraEnv } from './test-env';

export function assertTestInfra(databaseUrl: string, redisUrl: string): void {
  const dbName = new URL(databaseUrl).pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(`Refusing to reset database "${dbName}": test databases must end in _test.`);
  }
  const redisDb = Number(new URL(redisUrl).pathname.replace(/^\//, '') || '0');
  if (redisDb === 0) {
    throw new Error('Refusing to flush Redis db 0: point TEST_REDIS_URL at another db, e.g. /15.');
  }
}

/**
 * Empties every table of the test database (keeping the migrations) and flushes the test Redis
 * db. For integration files whose assertions depend on what other files left behind (past
 * topics, for one): call it in `beforeAll`, before starting a worker. Takes the URLs from the
 * test process's env, which the integration project points at the test infrastructure.
 */
export async function clearTestData(
  databaseUrl = process.env.DATABASE_URL ?? '',
  redisUrl = process.env.REDIS_URL ?? '',
): Promise<void> {
  assertTestInfra(databaseUrl, redisUrl);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'",
    );
    if (rows.length > 0) {
      const tables = rows.map((r) => `"public"."${r.tablename}"`).join(', ');
      await client.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
    }
  } finally {
    await client.end();
  }
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
  try {
    await redis.flushdb();
  } finally {
    redis.disconnect();
  }
}

export default async function setup(): Promise<void> {
  // Global setup runs in vitest's main process, where DATABASE_URL may be the development
  // database: always take the test URLs.
  const { DATABASE_URL: databaseUrl, REDIS_URL: redisUrl } = testInfraEnv() as {
    DATABASE_URL: string;
    REDIS_URL: string;
  };
  assertTestInfra(databaseUrl, redisUrl);

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
  } finally {
    await client.end();
  }
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: path.resolve(import.meta.dirname, '../../packages/db'),
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
  });

  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
  try {
    await redis.flushdb();
  } finally {
    redis.disconnect();
  }
}
