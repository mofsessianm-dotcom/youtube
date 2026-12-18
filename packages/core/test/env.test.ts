import { describe, expect, it } from 'vitest';
import { EnvError, parseEnv } from '../src/env';

const base = {
  DATABASE_URL: 'postgresql://tbbe:tbbe@127.0.0.1:5432/tbbe',
  REDIS_URL: 'redis://127.0.0.1:6379/0',
};

describe('env schema', () => {
  it('applies defaults: mock providers, loopback host, $10 cap', () => {
    const env = parseEnv(base);
    expect(env.PROVIDERS).toBe('mock');
    expect(env.WEB_HOST).toBe('127.0.0.1');
    expect(env.WEB_PORT).toBe(3000);
    expect(env.DEFAULT_COST_CAP_USD).toBe(10);
    expect(env.DATA_DIR).toBe('./data');
  });

  it('treats blank values as unset', () => {
    const env = parseEnv({ ...base, ANTHROPIC_API_KEY: '', WEB_HOST: '  ' });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.WEB_HOST).toBe('127.0.0.1');
  });

  it.each(['0.0.0.0', '192.168.1.10', '::'])('refuses to bind the dashboard to %s', (host) => {
    expect(() => parseEnv({ ...base, WEB_HOST: host })).toThrow(/loopback/);
  });

  it('accepts ::1 and localhost', () => {
    expect(parseEnv({ ...base, WEB_HOST: '::1' }).WEB_HOST).toBe('::1');
    expect(parseEnv({ ...base, WEB_HOST: 'localhost' }).WEB_HOST).toBe('localhost');
  });

  it('requires every key in live mode, and names them without leaking values', () => {
    let error: unknown;
    try {
      parseEnv({ ...base, PROVIDERS: 'live', ANTHROPIC_API_KEY: 'sk-secret-value' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EnvError);
    const message = (error as Error).message;
    expect(message).toMatch(/YOUTUBE_API_KEY/);
    expect(message).toMatch(/SEC_USER_AGENT/);
    expect(message).not.toMatch(/sk-secret-value/);
  });

  it('requires a contact email in SEC_USER_AGENT', () => {
    expect(() => parseEnv({ ...base, SEC_USER_AGENT: 'TBBE research' })).toThrow(/email/);
    expect(parseEnv({ ...base, SEC_USER_AGENT: 'TBBE research a@b.co' }).SEC_USER_AGENT).toBe(
      'TBBE research a@b.co',
    );
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() => parseEnv({ ...base, DATABASE_URL: 'mysql://x@127.0.0.1/db' })).toThrow(EnvError);
  });
});
