/**
 * `pnpm demo:kill-worker`: SIGKILLs the running worker (no graceful shutdown), to show that a
 * restarted worker re-runs only the interrupted stage.
 */
import { loadEnv } from '@tbbe/core';
import { readPidFile, workerPidFile } from '@tbbe/worker';

const env = loadEnv();
const file = workerPidFile(env.DATA_DIR);
const pid = readPidFile(file);
if (pid === null) {
  console.error(`No worker PID file at ${file}. Is the worker running (pnpm dev:worker)?`);
  process.exit(1);
}
try {
  process.kill(pid, 'SIGKILL');
  console.log(`Killed worker ${pid} with SIGKILL. Start it again with \`pnpm dev:worker\`.`);
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
    console.error(`Worker ${pid} is not running (stale PID file at ${file}).`);
    process.exit(1);
  }
  throw error;
}
