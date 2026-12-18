import { ZodError, z } from 'zod';

/** A failure worth retrying: rate limits, server errors, timeouts, dropped connections. */
export class RetryableError extends Error {
  override name = 'RetryableError';
  readonly status: number | undefined;
  constructor(message: string, options: { status?: number; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.status = options.status;
  }
}

/** A sourced fact the evidence contradicts. Fails fast: retrying won't change the evidence. */
export class ContradictedFactError extends Error {
  override name = 'ContradictedFactError';
}

export class NotImplementedError extends Error {
  override name = 'NotImplementedError';
}

/** The model (and any fallback) declined the request. Not retryable: the same request declines again. */
export class RefusalError extends Error {
  override name = 'RefusalError';
  constructor(
    message: string,
    readonly category: string | null,
  ) {
    super(message);
  }
}

export class PricingError extends Error {
  override name = 'PricingError';
}

/** A provider's daily quota is used up (e.g. YouTube). Not retryable today; resume after the reset. */
export class QuotaExhaustedError extends Error {
  override name = 'QuotaExhaustedError';
}

/**
 * Attached to an error thrown after a provider call that was billed anyway (a refusal after
 * output, or a response cut off at max_tokens), so the budget guard can record the spend.
 */
export function attachBilledResult<E extends Error>(error: E, billed: unknown): E {
  (error as E & { billedResult?: unknown }).billedResult = billed;
  return error;
}

export function billedResultOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'billedResult' in error
    ? (error as { billedResult: unknown }).billedResult
    : undefined;
}

export interface BudgetExceededDetails {
  episodeId: string;
  capUsd: string;
  spentUsd: string;
  heldUsd: string;
  estimateUsd: string;
}

/** Thrown by the budget guard before a paid call. The run pauses; nothing is spent. */
export class BudgetExceededError extends Error {
  override name = 'BudgetExceededError';
  constructor(readonly details: BudgetExceededDetails) {
    super(
      `Budget cap reached: spent $${details.spentUsd} + in flight $${details.heldUsd} + this call's estimate $${details.estimateUsd} would exceed the $${details.capUsd} cap. Paused before spending.`,
    );
  }
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429]);
const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EPIPE',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

function statusOf(error: object): number | undefined {
  const e = error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
  for (const candidate of [e.status, e.statusCode, e.response?.status]) {
    if (typeof candidate === 'number') return candidate;
  }
  return undefined;
}

/**
 * Retry only what retrying can fix: HTTP 429/5xx (and 408/409/425), timeouts and network
 * errors. Validation errors, contradicted facts, budget pauses and anything unknown fail fast.
 */
export function isRetryable(error: unknown, depth = 0): boolean {
  if (error instanceof RetryableError) return true;
  if (
    error instanceof ZodError ||
    error instanceof ContradictedFactError ||
    error instanceof BudgetExceededError ||
    error instanceof NotImplementedError ||
    error instanceof PricingError ||
    error instanceof RefusalError ||
    error instanceof QuotaExhaustedError
  ) {
    return false;
  }
  if (typeof error !== 'object' || error === null) return false;
  const status = statusOf(error);
  if (status !== undefined) return status >= 500 || RETRYABLE_STATUS.has(status);
  const name = (error as { name?: unknown }).name;
  if (name === 'TimeoutError' || name === 'AbortError') return true;
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && RETRYABLE_CODES.has(code)) return true;
  const cause = (error as { cause?: unknown }).cause;
  return depth < 5 && cause !== undefined && cause !== error
    ? isRetryable(cause, depth + 1)
    : false;
}

/** A readable message for StageRun.error and the dashboard. */
export function describeError(error: unknown): string {
  if (error instanceof ZodError) return `Validation failed:\n${z.prettifyError(error)}`;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}
