import { ProviderHttpError, RetryableError } from "@tbbe/core";

/** Spaces out requests so a provider never sees more than `perSecond` calls a second from us. */
export class RateLimiter {
  private next = 0;
  private readonly interval: number;

  constructor(perSecond: number) {
    this.interval = Math.ceil(1000 / perSecond);
  }

  async wait(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + this.interval;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  }
}

/**
 * GET a JSON document. Errors carry the status and the service's message,
 * never the request URL, so API keys in query strings are not leaked into logs.
 */
export async function getJson<T>(
  provider: string,
  url: string,
  options: { headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const signals = [AbortSignal.timeout(options.timeoutMs ?? 30_000)];
  if (options.signal) signals.push(options.signal);
  let response: Response;
  try {
    response = await fetch(url, { headers: options.headers, signal: AbortSignal.any(signals) });
  } catch (err) {
    const name = (err as Error).name;
    if (name === "TimeoutError" || name === "AbortError") throw new RetryableError(`${provider} request timed out`);
    throw new RetryableError(`${provider} request failed: ${(err as Error).message}`);
  }
  if (!response.ok) {
    let detail = response.statusText;
    try {
      const body = (await response.json()) as { error?: { message?: string } | string };
      detail = typeof body.error === "string" ? body.error : (body.error?.message ?? detail);
    } catch {
      // keep statusText
    }
    throw new ProviderHttpError(provider, response.status, detail);
  }
  return (await response.json()) as T;
}
