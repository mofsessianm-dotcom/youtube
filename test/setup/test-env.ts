import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Environment for the integration and gate suites. They never use DATABASE_URL/REDIS_URL from
 * .env: those point at development data. TEST_* (from .env or the environment) or these
 * defaults are used instead.
 */
/** Storage root shared by the two gate suites (the web gate reads what the engine gate wrote). */
export const GATE_DATA_DIR = './data/test-gate';

export function testInfraEnv(): Record<string, string> {
  const rootEnv = path.resolve(import.meta.dirname, '../../.env');
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  return {
    NODE_ENV: 'test',
    PROVIDERS: 'mock',
    DATABASE_URL:
      process.env.TEST_DATABASE_URL ?? 'postgresql://tbbe:tbbe@127.0.0.1:5432/tbbe_test',
    REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/15',
    QUEUE_PREFIX: 'tbbe-test',
    LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'warn',
  };
}
