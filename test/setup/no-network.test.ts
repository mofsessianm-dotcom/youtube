import { describe, expect, it } from 'vitest';

describe('test network guard', () => {
  it('refuses calls to external hosts, so no test can reach a paid API', async () => {
    await expect(fetch('https://api.anthropic.com/v1/messages')).rejects.toThrow(
      /may not call external hosts \(tried https:\/\/api\.anthropic\.com\)/,
    );
  });
});
