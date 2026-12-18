import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Walks up from `start` to the folder that holds pnpm-workspace.yaml. */
export function findRepoRoot(start: string = process.cwd()): string {
  // turbopackIgnore: the dashboard resolves this at runtime; there is nothing to bundle.
  if (process.env.TBBE_REPO_ROOT) return resolve(/*turbopackIgnore: true*/ process.env.TBBE_REPO_ROOT);
  let dir = resolve(/*turbopackIgnore: true*/ start);
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(/*turbopackIgnore: true*/ dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`Could not find the repository root (pnpm-workspace.yaml) above ${start}`);
}
