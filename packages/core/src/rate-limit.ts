import { setTimeout as sleep } from 'node:timers/promises';

/**
 * A token bucket: at most `ratePerSecond` calls per second on average, with bursts of up to
 * `burst`. Used to stay under SEC EDGAR's 10 requests/second fair-access limit.
 */
export class TokenBucket {
  private tokens: number;
  private last: number;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly ratePerSecond: number,
    private readonly burst = 1,
    private readonly now: () => number = () => Date.now(),
  ) {
    if (ratePerSecond <= 0) throw new Error('ratePerSecond must be positive');
    this.tokens = burst;
    this.last = now();
  }

  /** Resolves when a call may go ahead. Calls are served in order. */
  take(): Promise<void> {
    const turn = this.queue.then(() => this.waitForToken());
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  private async waitForToken(): Promise<void> {
    for (;;) {
      const now = this.now();
      this.tokens = Math.min(
        this.burst,
        this.tokens + ((now - this.last) / 1000) * this.ratePerSecond,
      );
      this.last = now;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await sleep(Math.ceil(((1 - this.tokens) / this.ratePerSecond) * 1000));
    }
  }
}
