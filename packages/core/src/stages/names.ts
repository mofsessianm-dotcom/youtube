/**
 * Every stage name the system will ever use, reserved up front so statuses, the dashboard and
 * the database enum don't need reworking when a stage is built. Order is pipeline order.
 */
export const BUILT_STAGE_NAMES = [
  'topic.discover',
  'topic.score',
  'gate.topic',
  'research.plan',
  'research.collect',
  'script.draft',
  'script.factcheck',
  'script.revise',
  'script.lint',
  'gate.script',
] as const;

export const RESERVED_STAGE_NAMES = [
  'scenes.plan',
  'voice.generate',
  'visuals.plan',
  'visuals.generate',
  'render.assemble',
  'packaging.generate',
  'shorts.cut',
  'qa.run',
  'gate.final',
  'publish.upload',
] as const;

/** The permanent engine health check (the milestone 0 dummy stages A, B and C). */
export const SELFTEST_STAGE_NAMES = ['selftest.a', 'selftest.b', 'selftest.c'] as const;

export const MAIN_STAGE_NAMES = [...BUILT_STAGE_NAMES, ...RESERVED_STAGE_NAMES] as const;
export const ALL_STAGE_NAMES = [...MAIN_STAGE_NAMES, ...SELFTEST_STAGE_NAMES] as const;

export type StageName = (typeof ALL_STAGE_NAMES)[number];

export function isStageName(value: string): value is StageName {
  return (ALL_STAGE_NAMES as readonly string[]).includes(value);
}

export function isGateName(name: string): boolean {
  return name.startsWith('gate.');
}

/** `gate.topic` → `topic`. */
export function gateKey(name: string): string {
  if (!isGateName(name)) throw new Error(`${name} is not a gate`);
  return name.slice('gate.'.length);
}
