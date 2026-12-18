import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { findRepoRoot } from "./repo";

const emptyToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

const EnvSchema = z
  .object({
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    REDIS_URL: z.string().min(1).default("redis://127.0.0.1:6379/0"),
    PROVIDERS: z.enum(["mock", "live"]).default("mock"),
    STORAGE_ROOT: z.string().default("./data"),
    WEB_PORT: z.coerce.number().int().positive().default(3000),
    ADMIN_PORT: z.coerce.number().int().nonnegative().default(3001),
    DEFAULT_COST_CAP_USD: z.coerce.number().positive().default(10),
    ANTHROPIC_API_KEY: optionalString,
    YOUTUBE_API_KEY: optionalString,
    SEC_USER_AGENT: optionalString,
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    WORKER_CONCURRENCY: z.coerce.number().int().positive().default(2),
    WORKER_LOCK_DURATION_MS: z.coerce.number().int().positive().default(30_000),
    WORKER_STALLED_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),
    RETRY_BASE_DELAY_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().nonnegative().optional()),
    INCLUDE_TEST_STAGES: z.preprocess(emptyToUndefined, z.enum(["0", "1"]).default("0")),
  })
  .superRefine((env, ctx) => {
    if (env.PROVIDERS !== "live") return;
    for (const key of ["ANTHROPIC_API_KEY", "YOUTUBE_API_KEY", "SEC_USER_AGENT"] as const) {
      if (!env[key]) {
        ctx.addIssue({ code: "custom", path: [key], message: `${key} is required when PROVIDERS=live` });
      }
    }
  });

export type Env = z.infer<typeof EnvSchema> & {
  repoRoot: string;
  /** STORAGE_ROOT resolved to an absolute path. */
  storageRoot: string;
};

export class EnvError extends Error {}

/**
 * Loads the repo-root .env (variables already set in the process win) and validates it.
 * Error messages name the variables but never print their values.
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env, start?: string): Env {
  const repoRoot = findRepoRoot(start);
  const envFile = join(repoRoot, ".env");
  if (source === process.env && existsSync(envFile)) process.loadEnvFile(envFile);

  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `- ${i.path.join(".") || "env"}: ${i.message}`).join("\n");
    throw new EnvError(`Invalid environment configuration:\n${problems}\nSee .env.example.`);
  }
  const env = parsed.data;
  const storageRoot = isAbsolute(env.STORAGE_ROOT) ? env.STORAGE_ROOT : resolve(repoRoot, env.STORAGE_ROOT);
  return { ...env, repoRoot, storageRoot };
}
