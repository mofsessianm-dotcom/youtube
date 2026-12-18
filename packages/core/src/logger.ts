import { pino, type Logger } from "pino";

export type { Logger };

const REDACT_PATHS = [
  "apiKey",
  "*.apiKey",
  "api_key",
  "*.api_key",
  "authorization",
  "*.authorization",
  "headers.authorization",
  'headers["x-api-key"]',
  "*.headers.authorization",
  '*.headers["x-api-key"]',
  "ANTHROPIC_API_KEY",
  "YOUTUBE_API_KEY",
  "*.ANTHROPIC_API_KEY",
  "*.YOUTUBE_API_KEY",
];

export function createLogger(level: string = "info", name = "tbbe"): Logger {
  return pino({ name, level, redact: { paths: REDACT_PATHS, censor: "[redacted]" } });
}
