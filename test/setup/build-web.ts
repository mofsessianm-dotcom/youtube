/** Global setup for the dashboard gate: one production build of apps/web for every gate file. */
import { execFileSync } from 'node:child_process';
import { REPO_ROOT } from './processes';

export default function setup(): void {
  execFileSync('pnpm', ['--filter', '@tbbe/web', 'build'], { cwd: REPO_ROOT, stdio: 'pipe' });
}
