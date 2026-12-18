import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveFromRoot } from '@tbbe/core';

/** Where the worker writes its PID, so `pnpm demo:kill-worker` can SIGKILL it. */
export function workerPidFile(dataDir: string): string {
  return path.join(resolveFromRoot(dataDir), 'run', 'worker.pid');
}

export function writePidFile(file: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${process.pid}\n`);
}

export function readPidFile(file: string): number | null {
  try {
    const pid = Number.parseInt(readFileSync(file, 'utf8').trim(), 10);
    return Number.isFinite(pid) ? pid : null;
  } catch {
    return null;
  }
}

export function removePidFile(file: string): void {
  if (readPidFile(file) === process.pid) rmSync(file, { force: true });
}
