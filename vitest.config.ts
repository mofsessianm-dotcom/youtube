import { existsSync } from 'node:fs';
import { configDefaults, defineConfig } from 'vitest/config';

// Test suites never touch development data: integration and gate tests use their own
// database and Redis db, taken from TEST_* (in .env or the environment) or these defaults.
if (existsSync('.env')) process.loadEnvFile('.env');
const infraEnv = {
  NODE_ENV: 'test',
  PROVIDERS: 'mock',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://tbbe:tbbe@127.0.0.1:5432/tbbe_test',
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/15',
  QUEUE_PREFIX: 'tbbe-test',
  LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'warn',
};

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: [
            'packages/*/test/**/*.test.ts',
            'apps/*/test/**/*.test.ts',
            'test/**/*.test.ts',
          ],
          exclude: [...configDefaults.exclude, '**/*.int.test.ts', '**/*.gate.test.ts'],
          env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
        },
      },
      {
        test: {
          name: 'integration',
          include: ['packages/*/test/**/*.int.test.ts', 'apps/*/test/**/*.int.test.ts'],
          globalSetup: ['test/setup/reset-test-infra.ts'],
          env: infraEnv,
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
      {
        test: {
          name: 'gate-engine',
          include: ['apps/worker/test/**/*.gate.test.ts'],
          globalSetup: ['test/setup/reset-test-infra.ts'],
          env: infraEnv,
          fileParallelism: false,
          testTimeout: 180_000,
          hookTimeout: 180_000,
        },
      },
      {
        test: {
          name: 'gate-web',
          include: ['apps/web/test/**/*.gate.test.ts'],
          env: infraEnv,
          fileParallelism: false,
          testTimeout: 300_000,
          hookTimeout: 300_000,
        },
      },
    ],
  },
});
