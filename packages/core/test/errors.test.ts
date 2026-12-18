import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  BudgetExceededError,
  ContradictedFactError,
  NotImplementedError,
  RetryableError,
  describeError,
  isRetryable,
} from '../src/errors';

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
const codeError = (code: string) => Object.assign(new Error(code), { code });

describe('retry classifier', () => {
  it.each([
    ['HTTP 429', httpError(429), true],
    ['HTTP 500', httpError(500), true],
    ['HTTP 503', httpError(503), true],
    ['HTTP 529 (overloaded)', httpError(529), true],
    ['HTTP 408', httpError(408), true],
    ['HTTP 400', httpError(400), false],
    ['HTTP 401', httpError(401), false],
    ['HTTP 404', httpError(404), false],
    [
      'axios-style response.status 502',
      Object.assign(new Error('x'), { response: { status: 502 } }),
      true,
    ],
    ['ECONNRESET', codeError('ECONNRESET'), true],
    ['ETIMEDOUT', codeError('ETIMEDOUT'), true],
    ['undici socket', codeError('UND_ERR_SOCKET'), true],
    ['TimeoutError', Object.assign(new Error('t'), { name: 'TimeoutError' }), true],
    [
      'wrapped network cause',
      new Error('fetch failed', { cause: codeError('ECONNREFUSED') }),
      true,
    ],
    ['RetryableError', new RetryableError('flaky'), true],
    ['ZodError', z.string().safeParse(1).error, false],
    ['ContradictedFactError', new ContradictedFactError('no'), false],
    ['NotImplementedError', new NotImplementedError('later'), false],
    [
      'BudgetExceededError',
      new BudgetExceededError({
        episodeId: 'e',
        capUsd: '1',
        spentUsd: '1',
        heldUsd: '0',
        estimateUsd: '1',
      }),
      false,
    ],
    ['plain Error', new Error('bug'), false],
    ['string', 'oops', false],
  ])('%s → retryable %s', (_label, error, expected) => {
    expect(isRetryable(error)).toBe(expected);
  });

  it('describes validation errors readably', () => {
    const error = z.object({ n: z.number() }).safeParse({ n: 'x' }).error;
    expect(describeError(error)).toMatch(/^Validation failed:/);
    expect(describeError(new RetryableError('flaky'))).toBe('RetryableError: flaky');
  });
});
