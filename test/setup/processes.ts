import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';

export const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

/**
 * A real child process (the worker or the web server) run through tsx, with its JSON log lines
 * collected so tests can wait for a message and print the log when something fails.
 */
export class ManagedProcess {
  readonly lines: string[] = [];
  readonly exited: Promise<number | null>;
  private readonly child: ChildProcess;

  constructor(
    readonly label: string,
    script: string,
    options: { cwd?: string; env: NodeJS.ProcessEnv },
  ) {
    this.child = spawn(process.execPath, ['--import', 'tsx', script], {
      cwd: options.cwd ?? REPO_ROOT,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const collect = (chunk: Buffer) => {
      for (const line of chunk.toString().split('\n')) if (line.trim()) this.lines.push(line);
    };
    this.child.stdout?.on('data', collect);
    this.child.stderr?.on('data', collect);
    this.exited = once(this.child, 'exit').then(([code]) => code as number | null);
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get running(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  /** Messages (the `msg` field) of every JSON log line so far. */
  messages(): string[] {
    return this.lines.flatMap((line) => {
      try {
        const parsed = JSON.parse(line) as { msg?: string };
        return parsed.msg ? [parsed.msg] : [];
      } catch {
        return [];
      }
    });
  }

  /** The first JSON log line whose msg includes `text`. */
  async waitForLog(text: string, timeoutMs = 60_000): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const line of this.lines) {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          if (typeof parsed.msg === 'string' && parsed.msg.includes(text)) return parsed;
        } catch {
          // not JSON (tsx or Next output)
        }
      }
      if (!this.running) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`${this.label}: no log "${text}" within ${timeoutMs} ms.\n${this.tail()}`);
  }

  kill(signal: NodeJS.Signals): void {
    this.child.kill(signal);
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.kill('SIGTERM');
    const timer = setTimeout(() => this.kill('SIGKILL'), 15_000);
    await this.exited;
    clearTimeout(timer);
  }

  tail(n = 40): string {
    return this.lines.slice(-n).join('\n');
  }
}
