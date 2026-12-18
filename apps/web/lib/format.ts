import type { Prisma } from '@tbbe/db';

export function usd(value: Prisma.Decimal | number | null | undefined, digits = 4): string {
  if (value === null || value === undefined) return '$0';
  const n = typeof value === 'number' ? value : value.toNumber();
  return `$${n.toFixed(digits)}`;
}

export function time(date: Date | null | undefined): string {
  if (!date) return '—';
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

export function duration(start: Date | null, end: Date | null): string {
  if (!start || !end) return '—';
  const ms = end.getTime() - start.getTime();
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function short(key: string, n = 10): string {
  return key.length > n ? `${key.slice(0, n)}…` : key;
}

/** Badge colour family for an episode or run status. */
export function tone(status: string): 'ok' | 'warn' | 'bad' | 'busy' | 'idle' {
  if (['succeeded', 'completed', 'published', 'reused', 'approved'].includes(status)) return 'ok';
  if (status === 'paused_budget' || status.startsWith('awaiting') || status === 'awaiting_approval')
    return 'warn';
  if (status.endsWith('failed') || status === 'rejected' || status === 'canceled') return 'bad';
  if (status.endsWith('running') || status === 'queued') return 'busy';
  return 'idle';
}

/** BUILD_BRIEF.md's target for one episode's Claude spend (the cap is separate). */
export const CLAUDE_TARGET_USD = 8;
