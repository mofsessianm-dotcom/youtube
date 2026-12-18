import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { NotImplementedError } from '../src/errors';
import { createDefaultRegistry } from '../src/stages/catalog';
import { ALL_STAGE_NAMES, BUILT_STAGE_NAMES } from '../src/stages/names';
import { StageRegistry } from '../src/stages/registry';
import { defineStage } from '../src/stages/types';

describe('stage registry', () => {
  const registry = createDefaultRegistry();

  it('registers every reserved stage and both pipelines', () => {
    expect(
      registry
        .list()
        .map((s) => s.name)
        .sort(),
    ).toEqual([...ALL_STAGE_NAMES].sort());
    // Milestone 1 runs the main pipeline up to gate.script.
    expect(registry.pipeline('main').stages).toEqual(BUILT_STAGE_NAMES);
    expect(registry.pipeline('main').completeStatus).toBe('completed');
    expect(registry.pipeline('selftest').stages).toEqual([
      'selftest.a',
      'selftest.b',
      'selftest.c',
    ]);
  });

  it('marks gates, paid stages and runtimes from the build plan', () => {
    expect(registry.get('gate.topic').isGate).toBe(true);
    expect(registry.get('script.lint').paid).toBe(false);
    expect(registry.get('script.draft').paid).toBe(true);
    expect(registry.get('render.assemble').runtime).toBe('remotion');
    expect(registry.get('selftest.a').paid).toBe(true);
  });

  it('placeholders refuse to run and say which milestone builds them', async () => {
    const stage = registry.get('voice.generate');
    expect(stage.implemented).toBe(false);
    await expect(stage.run({} as never)).rejects.toThrow(NotImplementedError);
    await expect(stage.run({} as never)).rejects.toThrow(/milestone 2/);
  });

  it('rejects unknown names, duplicates and misused gate flags', () => {
    const r = new StageRegistry();
    const base = {
      version: 1,
      milestone: 0,
      inputSchema: z.unknown(),
      outputSchema: z.unknown(),
      run: async () => null,
    };
    expect(() => r.register(defineStage({ ...base, name: 'nope.stage' as never }))).toThrow(
      /reserved/,
    );
    r.register(defineStage({ ...base, name: 'selftest.a' }));
    expect(() => r.register(defineStage({ ...base, name: 'selftest.a' }))).toThrow(/already/);
    expect(() => r.register(defineStage({ ...base, name: 'selftest.b', isGate: true }))).toThrow(
      /gate/,
    );
    expect(() =>
      r.definePipeline({ name: 'x', stages: ['selftest.c'], completeStatus: 'completed' }),
    ).toThrow(/Unknown stage/);
  });
});
