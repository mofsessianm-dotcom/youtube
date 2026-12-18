import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { z } from 'zod';
import { RetryableError } from '../errors';

/** Exit code a helper uses to say "temporary failure, try again" (EX_TEMPFAIL). */
export const EXIT_RETRYABLE = 75;

export class ToolError extends Error {
  override name = 'ToolError';
}

export interface RunJsonToolOptions<S extends z.ZodType> {
  command: string;
  args?: string[];
  input: unknown;
  outputSchema: S;
  timeoutMs?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Runs a helper (Python helpers from milestone 2, FFmpeg wrappers, ...) with JSON in and out:
 * writes the request to a temp file, runs `command ...args --in req.json --out res.json`,
 * then reads and validates the response. Exit 0 = success, 75 = retryable, anything else =
 * failure. A timeout counts as retryable.
 */
export async function runJsonTool<S extends z.ZodType>(
  options: RunJsonToolOptions<S>,
): Promise<z.infer<S>> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tbbe-tool-'));
  const requestFile = path.join(dir, 'req.json');
  const responseFile = path.join(dir, 'res.json');
  try {
    await writeFile(requestFile, JSON.stringify(options.input));
    const { code, stderr, timedOut } = await run(
      options.command,
      [...(options.args ?? []), '--in', requestFile, '--out', responseFile],
      options,
    );
    const tail = stderr.slice(-2000).trim();
    const label = [options.command, ...(options.args ?? [])].join(' ');
    if (timedOut) throw new RetryableError(`${label} timed out after ${options.timeoutMs} ms`);
    if (code === EXIT_RETRYABLE)
      throw new RetryableError(`${label} reported a temporary failure: ${tail}`);
    if (code !== 0) throw new ToolError(`${label} exited with code ${code}: ${tail}`);
    const raw = JSON.parse(await readFile(responseFile, 'utf8')) as unknown;
    return options.outputSchema.parse(raw);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<{ code: number | null; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    let timedOut = false;
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-64_000);
    });
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
        }, options.timeoutMs)
      : null;
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, stderr, timedOut });
    });
  });
}
