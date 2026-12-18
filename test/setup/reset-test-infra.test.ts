import { describe, expect, it } from 'vitest';
import { assertTestInfra } from './reset-test-infra';

describe('test infra reset guard', () => {
  const redis = 'redis://127.0.0.1:6379/15';
  it('accepts a *_test database and a non-zero Redis db', () => {
    expect(() =>
      assertTestInfra('postgresql://tbbe:tbbe@127.0.0.1:5432/tbbe_test', redis),
    ).not.toThrow();
  });
  it('refuses the development database', () => {
    expect(() => assertTestInfra('postgresql://tbbe:tbbe@127.0.0.1:5432/tbbe', redis)).toThrow(
      /_test/,
    );
  });
  it('refuses Redis db 0', () => {
    expect(() =>
      assertTestInfra('postgresql://u@127.0.0.1/x_test', 'redis://127.0.0.1:6379'),
    ).toThrow(/db 0/);
  });
});
