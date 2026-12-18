import { describe, expect, it } from 'vitest';
import { computeIdempotencyKey, computeInputHash } from '../src/engine/keys';
import { canonicalJson } from '../src/json';

describe('canonicalJson', () => {
  it('sorts keys at every level and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: 2 } })).toBe('{"a":{"c":2,"d":[3,1]},"b":1}');
  });
  it('drops undefined properties and serialises dates', () => {
    expect(canonicalJson({ a: undefined, d: new Date('2026-01-02T03:04:05Z') })).toBe(
      '{"d":"2026-01-02T03:04:05.000Z"}',
    );
  });
  it('refuses values JSON cannot represent', () => {
    expect(() => canonicalJson({ n: Number.NaN })).toThrow(TypeError);
  });
});

describe('idempotency key', () => {
  const base = {
    episodeId: 'e1',
    stage: 'selftest.a',
    stageVersion: 1,
    inputHash: computeInputHash({ x: 1, y: 2 }),
  };
  it('ignores key order in the input', () => {
    expect(computeInputHash({ y: 2, x: 1 })).toBe(base.inputHash);
  });
  it('is stable', () => {
    expect(computeIdempotencyKey(base)).toBe(computeIdempotencyKey({ ...base }));
    expect(computeIdempotencyKey(base)).toMatch(/^[0-9a-f]{64}$/);
  });
  it.each([
    ['episode', { episodeId: 'e2' }],
    ['stage', { stage: 'selftest.b' }],
    ['version', { stageVersion: 2 }],
    ['input', { inputHash: computeInputHash({ x: 1, y: 3 }) }],
  ])('changes when the %s changes', (_label, change) => {
    expect(computeIdempotencyKey({ ...base, ...change })).not.toBe(computeIdempotencyKey(base));
  });
});
