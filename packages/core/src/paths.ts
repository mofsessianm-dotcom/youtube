import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Finds the monorepo root (the folder holding pnpm-workspace.yaml), starting from `start`
 * and walking up. Every relative path in config (DATA_DIR, config/*.json) resolves against it,
 * so the web app (cwd apps/web) and the worker (cwd apps/worker or the root) agree.
 */
export function findRepoRoot(start: string = process.cwd()): string {
  const override = process.env.TBBE_ROOT;
  if (override) return path.resolve(override);
  let dir = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(start);
    dir = parent;
  }
}

export function resolveFromRoot(p: string, root: string = findRepoRoot()): string {
  return path.isAbsolute(p) ? p : path.resolve(root, p);
}
