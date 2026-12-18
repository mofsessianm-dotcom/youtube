import { ALL_STAGE_NAMES, gateKey, isGateName } from './names';

/**
 * Episode statuses are derived from the stage list, so adding a stage never means hand-editing
 * the enum: `scripts/gen-status-enum.ts` writes this list into schema.prisma, and a unit test
 * fails if the two drift apart.
 */
export const FIXED_LEADING_STATUSES = ['created'] as const;
export const FIXED_TRAILING_STATUSES = [
  'paused_budget',
  'completed',
  'published',
  'rejected',
  'canceled',
] as const;

/** `topic.discover` → `topic_discover`. */
export function stageSlug(stage: string): string {
  return stage.replace(/\./g, '_');
}

export function runningStatus(stage: string): string {
  return `${stageSlug(stage)}_running`;
}

export function failedStatus(stage: string): string {
  return `${stageSlug(stage)}_failed`;
}

export function awaitingStatus(gate: string): string {
  return `awaiting_${gateKey(gate)}_approval`;
}

export function statusesForStage(stage: string): string[] {
  return isGateName(stage) ? [awaitingStatus(stage)] : [runningStatus(stage), failedStatus(stage)];
}

export function episodeStatuses(stages: readonly string[] = ALL_STAGE_NAMES): string[] {
  return [
    ...FIXED_LEADING_STATUSES,
    ...stages.flatMap(statusesForStage),
    ...FIXED_TRAILING_STATUSES,
  ];
}

/** Statuses after which nothing runs until a person acts. */
export const TERMINAL_STATUSES = ['completed', 'published', 'rejected', 'canceled'] as const;

/** The stage an episode status points at, or null for fixed statuses. */
export function stageFromStatus(
  status: string,
  stages: readonly string[] = ALL_STAGE_NAMES,
): string | null {
  for (const stage of stages) {
    if (statusesForStage(stage).includes(status)) return stage;
  }
  return null;
}
