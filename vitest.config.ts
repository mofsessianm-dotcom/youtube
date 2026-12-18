import { configDefaults, defineConfig } from 'vitest/config';
import { GATE_DATA_DIR, testInfraEnv } from './test/setup/test-env.ts';

// Integration and gate suites never touch development data: see test/setup/test-env.ts.
const infraEnv = testInfraEnv();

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
          setupFiles: ['test/setup/no-network.ts'],
          env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
        },
      },
      {
        test: {
          name: 'integration',
          include: ['packages/*/test/**/*.int.test.ts', 'apps/*/test/**/*.int.test.ts'],
          globalSetup: ['test/setup/reset-test-infra.ts'],
          setupFiles: ['test/setup/no-network.ts'],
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
          globalSetup: ['test/setup/reset-test-infra.ts', 'test/setup/reset-gate-data.ts'],
          env: { ...infraEnv, DATA_DIR: GATE_DATA_DIR },
          fileParallelism: false,
          testTimeout: 180_000,
          hookTimeout: 180_000,
        },
      },
      {
        test: {
          name: 'gate-web',
          include: ['apps/web/test/**/*.gate.test.ts'],
          globalSetup: ['test/setup/build-web.ts'],
          env: { ...infraEnv, DATA_DIR: GATE_DATA_DIR },
          fileParallelism: false,
          testTimeout: 300_000,
          hookTimeout: 300_000,
        },
      },
    ],
  },
});
