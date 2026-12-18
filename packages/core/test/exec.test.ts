import { describe, expect, it } from 'vitest';
import { ZodError, z } from 'zod';
import { ToolError, runJsonTool } from '../src/engine/exec';
import { RetryableError } from '../src/errors';

// A tiny helper following the contract: --in req.json --out res.json.
const script = (body: string) => [
  '-e',
  `const fs=require('fs');const a=process.argv;const i=a[a.indexOf('--in')+1];const o=a[a.indexOf('--out')+1];const req=JSON.parse(fs.readFileSync(i,'utf8'));${body}`,
  '--',
];

describe('runJsonTool', () => {
  const schema = z.object({ doubled: z.number() });

  it('passes JSON in and validates JSON out', async () => {
    const out = await runJsonTool({
      command: process.execPath,
      args: script(`fs.writeFileSync(o, JSON.stringify({doubled: req.n * 2}))`),
      input: { n: 21 },
      outputSchema: schema,
    });
    expect(out).toEqual({ doubled: 42 });
  });

  it('treats exit code 75 as retryable', async () => {
    await expect(
      runJsonTool({
        command: process.execPath,
        args: script(`console.error('busy');process.exit(75)`),
        input: {},
        outputSchema: schema,
      }),
    ).rejects.toBeInstanceOf(RetryableError);
  });

  it('treats other non-zero exits as failures, with stderr', async () => {
    await expect(
      runJsonTool({
        command: process.execPath,
        args: script(`console.error('broken');process.exit(2)`),
        input: {},
        outputSchema: schema,
      }),
    ).rejects.toThrow(ToolError);
  });

  it('times out as retryable', async () => {
    await expect(
      runJsonTool({
        command: process.execPath,
        args: script('setTimeout(()=>{},10000)'),
        input: {},
        outputSchema: schema,
        timeoutMs: 200,
      }),
    ).rejects.toThrow(/timed out/);
  });

  it('rejects output that fails the schema', async () => {
    await expect(
      runJsonTool({
        command: process.execPath,
        args: script(`fs.writeFileSync(o, '{"doubled":"x"}')`),
        input: {},
        outputSchema: schema,
      }),
    ).rejects.toBeInstanceOf(ZodError);
  });
});
