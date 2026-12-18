/**
 * Global setup for the integration and gate suites: wipes and re-migrates the *test* database
 * and flushes the *test* Redis db. Refuses to run against anything that doesn't look like test
 * infrastructure, so a misconfigured env can never wipe development data.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { Redis } from 'ioredis';
import pg from 'pg';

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

export default async function setup(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  if (!databaseUrl || !redisUrl) throw new Error('DATABASE_URL and REDIS_URL must be set');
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
