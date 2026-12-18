import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { findRepoRoot } from './paths';

/** Addresses the dashboard may bind to. There is no auth yet, so nothing public is allowed. */
export const LOOPBACK_HOSTS = ['127.0.0.1', '::1', 'localhost'] as const;

const blankToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const optionalString = z.preprocess(blankToUndefined, z.string().optional());
const positiveInt = (def: number) =>
  z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(def));

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PROVIDERS: z.enum(['mock', 'live']).default('mock'),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    DATA_DIR: z.preprocess(blankToUndefined, z.string().default('./data')),
    WEB_HOST: z.preprocess(
      blankToUndefined,
      z
        .string()
        .default('127.0.0.1')
        .refine((h) => (LOOPBACK_HOSTS as readonly string[]).includes(h), {
          message: `must be a loopback address (${LOOPBACK_HOSTS.join(', ')}): the dashboard has no auth yet`,
        }),
    ),
    WEB_PORT: z.preprocess(
      blankToUndefined,
      z.coerce.number().int().min(1).max(65535).default(3000),
    ),
    LOG_LEVEL: z.preprocess(
      blankToUndefined,
      z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    ),
    LOG_PRETTY: z.preprocess(blankToUndefined, z.enum(['true', 'false']).optional()),
    QUEUE_PREFIX: z.preprocess(
      blankToUndefined,
      z
        .string()
        .regex(/^[a-z0-9-]+$/, 'lowercase letters, digits and dashes only')
        .default('tbbe'),
    ),
    QUEUE_LOCK_DURATION_MS: positiveInt(30_000),
    QUEUE_STALLED_INTERVAL_MS: positiveInt(30_000),
    RETRY_BASE_DELAY_MS: positiveInt(5_000),
    WORKER_CONCURRENCY: positiveInt(2),
    /** Provider record/replay: off (default), replay (tests) or record (calls live APIs). */
    FIXTURES: z.preprocess(blankToUndefined, z.enum(['off', 'replay', 'record']).default('off')),
    FIXTURES_DIR: z.preprocess(
      blankToUndefined,
      z.string().default('./packages/providers/fixtures'),
    ),
    DEFAULT_COST_CAP_USD: z.preprocess(blankToUndefined, z.coerce.number().positive().default(10)),
    ANTHROPIC_API_KEY: optionalString,
    YOUTUBE_API_KEY: optionalString,
    SEC_USER_AGENT: z.preprocess(
      blankToUndefined,
      z
        .string()
        .regex(
          /\S+@\S+\.\S+/,
          'must include a contact email, e.g. "TBBE research jane@example.com"',
        )
        .optional(),
    ),
  })
  .superRefine((env, ctx) => {
    if (env.PROVIDERS !== 'live') return;
    for (const key of ['ANTHROPIC_API_KEY', 'YOUTUBE_API_KEY', 'SEC_USER_AGENT'] as const) {
      if (!env[key]) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'required when PROVIDERS=live' });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {
  override name = 'EnvError';
}

/** Validates an env-like record. Throws EnvError listing every problem (never the values). */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new EnvError(`Invalid environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/**
 * Loads `.env` from the repo root (variables already set in the environment win), then
 * validates process.env. Call once at process start.
 */
export function loadEnv(): Env {
  const file = path.join(findRepoRoot(), '.env');
  if (existsSync(file)) process.loadEnvFile(file);
  return parseEnv(process.env);
}
