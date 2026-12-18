/**
 * Global setup for the engine gate: empties the gate storage folder once, before any gate file
 * runs, so each file's episodes keep their stored outputs and snapshots whatever order the
 * files run in. The dashboard gate then reads what they wrote.
 */
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { GATE_DATA_DIR } from './test-env';

export default function setup(): void {
  const dir = path.resolve(import.meta.dirname, '../..', GATE_DATA_DIR);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}
