import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { resolveFromRoot } from '../paths';

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** Reads and zod-validates a JSON config file (path relative to the repo root). */
export function loadJsonConfig<S extends z.ZodType>(relativePath: string, schema: S): z.infer<S> {
  const file = resolveFromRoot(relativePath);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new ConfigError(`Cannot read ${relativePath}: ${(error as Error).message}`);
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new ConfigError(`Invalid ${relativePath}:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
