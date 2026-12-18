import { describe, expect, it } from 'vitest';
import { RetryableError, isRetryable } from '../src/errors';
import { selftestB, selftestParamsSchema } from '../src/stages/selftest';

describe('selftest stages', () => {
  const params = selftestParamsSchema.parse({});
  const input = { params, greeting: 'hi' };
  const ctx = (attempt: number) => ({ input, attempt }) as never;

  it('defaults: B fails once, C runs 3 seconds', () => {
    expect(params).toEqual({ failBOnFirstAttempt: true, cDurationMs: 3000, label: 'selftest' });
  });

  it('B throws a retryable error on attempt 1 and succeeds on attempt 2', async () => {
    const error = await selftestB.run(ctx(1)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RetryableError);
    expect(isRetryable(error)).toBe(true);
    await expect(selftestB.run(ctx(2))).resolves.toMatchObject({ bChecked: true });
  });
});
