import { tone } from '../lib/format';

export function Badge({ status, label }: { status: string; label?: string }) {
  return (
    <span className={`badge badge-${tone(status)}`} data-status={status}>
      {label ?? status}
    </span>
  );
}

export function SpendBar({ spent, cap }: { spent: number; cap: number }) {
  const pct = cap > 0 ? Math.min(100, (spent / cap) * 100) : 0;
  return (
    <span className="bar" title={`${pct.toFixed(1)}% of cap`}>
      <span className={`bar-fill ${pct >= 100 ? 'bar-full' : ''}`} style={{ width: `${pct}%` }} />
    </span>
  );
}
