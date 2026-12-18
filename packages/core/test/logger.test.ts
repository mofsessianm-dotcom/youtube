import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _enc, callback) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      callback();
    },
  });
  return { lines, logger: createLogger({ level: 'info', destination }) };
}

describe('logger', () => {
  it('redacts keys, auth headers, the SEC user agent and connection strings', () => {
    const { lines, logger } = capture();
    logger.info(
      {
        ANTHROPIC_API_KEY: 'sk-ant-secret',
        apiKey: 'k1',
        headers: {
          authorization: 'Bearer t',
          'x-api-key': 'k2',
          'user-agent': 'TBBE jane@example.com',
        },
        env: { DATABASE_URL: 'postgresql://u:pw@h/db', SEC_USER_AGENT: 'TBBE jane@example.com' },
        request: { apiKey: 'k3' },
        safe: 'visible',
      },
      'call',
    );
    const text = JSON.stringify(lines[0]);
    for (const secret of [
      'sk-ant-secret',
      'k1',
      'Bearer t',
      'k2',
      'jane@example.com',
      'pw@h',
      'k3',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('[redacted]');
    expect(lines[0]?.safe).toBe('visible');
  });

  it('carries episodeId, stage and runId on child loggers', () => {
    const { lines, logger } = capture();
    logger.child({ episodeId: 'e1', stage: 'selftest.a', runId: 'r1' }).info('started');
    expect(lines[0]).toMatchObject({
      episodeId: 'e1',
      stage: 'selftest.a',
      runId: 'r1',
      msg: 'started',
    });
  });
});
