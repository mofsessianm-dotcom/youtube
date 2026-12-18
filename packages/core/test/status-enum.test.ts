import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_STAGE_NAMES, MAIN_STAGE_NAMES } from '../src/stages/names';
import {
  awaitingStatus,
  episodeStatuses,
  failedStatus,
  runningStatus,
  stageFromStatus,
} from '../src/stages/status';
import { readStatusEnum, renderStatusEnum, replaceStatusEnum } from '../src/stages/status-enum';

const schemaPath = path.resolve(import.meta.dirname, '../../db/prisma/schema.prisma');

describe('episode status enum', () => {
  it('schema.prisma matches the stage registry (run `pnpm db:gen-status` if this fails)', () => {
    const schema = readFileSync(schemaPath, 'utf8');
    expect(readStatusEnum(schema)).toEqual(episodeStatuses());
  });

  it('reserves all 20 main stage names, gates included', () => {
    expect(MAIN_STAGE_NAMES).toHaveLength(20);
    expect(MAIN_STAGE_NAMES).toContain('publish.upload');
    expect(ALL_STAGE_NAMES).toContain('selftest.c');
  });

  it('derives running/failed for stages and awaiting for gates', () => {
    expect(runningStatus('topic.discover')).toBe('topic_discover_running');
    expect(failedStatus('script.lint')).toBe('script_lint_failed');
    expect(awaitingStatus('gate.script')).toBe('awaiting_script_approval');
    const statuses = episodeStatuses();
    expect(statuses).toContain('awaiting_final_approval');
    expect(statuses).not.toContain('gate_topic_running');
    expect(statuses).toEqual(expect.arrayContaining(['created', 'paused_budget', 'published']));
    expect(new Set(statuses).size).toBe(statuses.length);
  });

  it('maps a status back to its stage', () => {
    expect(stageFromStatus('selftest_c_running')).toBe('selftest.c');
    expect(stageFromStatus('awaiting_topic_approval')).toBe('gate.topic');
    expect(stageFromStatus('paused_budget')).toBeNull();
  });

  it('replaces only the generated block', () => {
    const src = 'a\n// <generated:EpisodeStatus>\nold\n// </generated:EpisodeStatus>\nb';
    const out = replaceStatusEnum(src, renderStatusEnum(['x', 'y']));
    expect(out.startsWith('a\n')).toBe(true);
    expect(out.endsWith('\nb')).toBe(true);
    expect(readStatusEnum(out)).toEqual(['x', 'y']);
    expect(() => replaceStatusEnum('no markers', 'z')).toThrow(/markers/);
  });
});
