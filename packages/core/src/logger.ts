import { type DestinationStream, type Logger, pino } from 'pino';

export type { Logger };

/**
 * Paths pino replaces with "[redacted]". Covers the provider keys, auth headers, the SEC user
 * agent (it holds a personal email) and connection strings (they hold passwords), at the top
 * level and one level down. Don't log whole env objects or request configs deeper than that.
 */
export const REDACT_PATHS = [
  'ANTHROPIC_API_KEY',
  'YOUTUBE_API_KEY',
  'SEC_USER_AGENT',
  'DATABASE_URL',
  'REDIS_URL',
  'apiKey',
  'api_key',
  'password',
  'token',
  'authorization',
  'userAgent',
  'headers.authorization',
  'headers["x-api-key"]',
  'headers["x-goog-api-key"]',
  'headers["user-agent"]',
  '*.ANTHROPIC_API_KEY',
  '*.YOUTUBE_API_KEY',
  '*.SEC_USER_AGENT',
  '*.DATABASE_URL',
  '*.REDIS_URL',
  '*.apiKey',
  '*.api_key',
  '*.password',
  '*.token',
  '*.authorization',
  '*.userAgent',
  '*.headers.authorization',
  '*.headers["x-api-key"]',
  '*.headers["x-goog-api-key"]',
  '*.headers["user-agent"]',
];

export interface LoggerOptions {
  level?: string;
  pretty?: boolean;
  name?: string;
  /** For tests: write to this stream instead of stdout. */
  destination?: DestinationStream;
}

/** Structured JSON logs. Child loggers add `episodeId`, `stage` and `runId` bindings. */
export function createLogger(options: LoggerOptions = {}): Logger {
  const base = {
    level: options.level ?? 'info',
    name: options.name ?? 'tbbe',
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
  };
  if (options.destination) return pino(base, options.destination);
  if (options.pretty) {
    return pino({ ...base, transport: { target: 'pino-pretty', options: { colorize: true } } });
  }
  return pino(base);
}

export function loggerFromEnv(
  env: { LOG_LEVEL: string; LOG_PRETTY?: 'true' | 'false' | undefined; NODE_ENV: string },
  name?: string,
): Logger {
  const pretty = env.LOG_PRETTY ? env.LOG_PRETTY === 'true' : env.NODE_ENV === 'development';
  return createLogger({ level: env.LOG_LEVEL, pretty, ...(name ? { name } : {}) });
}
