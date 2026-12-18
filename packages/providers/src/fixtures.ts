import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJson, sha256Hex } from '@tbbe/core';

export type FixtureMode = 'replay' | 'record' | 'off';

export class FixtureMissingError extends Error {
  override name = 'FixtureMissingError';
}

const SECRET_KEY = /api[-_]?key|authorization|token|secret|password|user[-_]?agent|cookie/i;

/** Replaces secret-looking fields, and any known secret values, before a fixture is written. */
export function redactSecrets(
  value: unknown,
  secrets: readonly string[] = knownSecrets(),
): unknown {
  if (typeof value === 'string') {
    return secrets.reduce((s, secret) => (secret ? s.split(secret).join('[redacted]') : s), value);
  }
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, secrets));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) ? '[redacted]' : redactSecrets(v, secrets),
      ]),
    );
  }
  return value;
}

function knownSecrets(): string[] {
  return ['ANTHROPIC_API_KEY', 'YOUTUBE_API_KEY', 'SEC_USER_AGENT']
    .map((k) => process.env[k])
    .filter((v): v is string => typeof v === 'string' && v.length >= 6);
}

interface FixtureFile {
  provider: string;
  method: string;
  request: unknown;
  response: unknown;
  recordedAt: string;
}

/**
 * Record/replay for provider calls. Live adapters wrap each request in `run()`:
 * - `replay` (tests): return the stored response; a missing fixture is an error, never a live call
 * - `record`: make the live call, store the redacted request and response, return the response
 * - `off`: just make the live call
 * Fixtures are keyed by a hash of (provider, method, canonical request).
 */
export class FixtureStore {
  constructor(
    readonly dir: string,
    readonly mode: FixtureMode,
  ) {}

  fileFor(provider: string, method: string, request: unknown): string {
    const hash = sha256Hex(canonicalJson({ provider, method, request })).slice(0, 16);
    return path.join(this.dir, provider, `${method}-${hash}.json`);
  }

  async run<T>(
    provider: string,
    method: string,
    request: unknown,
    live: () => Promise<T>,
  ): Promise<T> {
    if (this.mode === 'off') return live();
    const file = this.fileFor(provider, method, request);
    if (this.mode === 'replay') {
      let raw: string;
      try {
        raw = await readFile(file, 'utf8');
      } catch {
        throw new FixtureMissingError(
          `No fixture for ${provider}.${method} at ${path.relative(process.cwd(), file)}. ` +
            'Record it once with PROVIDERS=live and FIXTURES=record (that run calls the real API).',
        );
      }
      return (JSON.parse(raw) as FixtureFile).response as T;
    }
    const response = await live();
    const fixture: FixtureFile = {
      provider,
      method,
      request: redactSecrets(request),
      response: redactSecrets(response),
      recordedAt: new Date().toISOString(),
    };
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(fixture, null, 2)}\n`);
    return response;
  }
}
