import { ZodError } from "zod";

/** A transient failure worth retrying (rate limit, timeout, network blip). */
export class RetryableError extends Error {
  override name = "RetryableError";
}

/** A failure that retrying will not fix (bad input, contradicted facts, missing config). */
export class FatalError extends Error {
  override name = "FatalError";
}

export class BudgetExceededError extends Error {
  override name = "BudgetExceededError";
  constructor(
    readonly episodeId: string,
    readonly capUsd: number,
    readonly spentUsd: number,
    readonly estimateUsd: number,
  ) {
    super(
      `Episode spend cap reached: $${spentUsd.toFixed(4)} spent + $${estimateUsd.toFixed(4)} estimated exceeds the $${capUsd.toFixed(2)} cap`,
    );
  }
}

/** An HTTP error from an outside service. 429 and 5xx are retryable. */
export class ProviderHttpError extends Error {
  override name = "ProviderHttpError";
  constructor(
    readonly provider: string,
    readonly status: number,
    message: string,
  ) {
    super(`${provider} returned HTTP ${status}: ${message}`);
  }
}

const RETRYABLE_CODES = new Set([
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);

const retryableStatus = (status: number) => status === 408 || status === 429 || status >= 500;

/**
 * Only transient failures are retried. Anything unrecognised fails fast,
 * so a bug never burns paid calls on repeated attempts.
 */
export function isRetryable(err: unknown): boolean {
  if (err instanceof BudgetExceededError || err instanceof FatalError || err instanceof ZodError) return false;
  if (err instanceof RetryableError) return true;
  if (err instanceof ProviderHttpError) return retryableStatus(err.status);
  if (err && typeof err === "object") {
    const e = err as { code?: unknown; status?: unknown; name?: unknown; cause?: unknown };
    if (typeof e.code === "string" && RETRYABLE_CODES.has(e.code)) return true;
    if (typeof e.status === "number") return retryableStatus(e.status);
    if (e.name === "TimeoutError" || e.name === "APIConnectionError" || e.name === "APIConnectionTimeoutError") return true;
    if (e.cause && e.cause !== err) return isRetryable(e.cause);
  }
  return false;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ZodError) {
    return `Validation failed: ${err.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}
