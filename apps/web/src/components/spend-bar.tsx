import { usd } from "@/lib/format";

export function SpendBar({ spent, cap }: { spent: number; cap: number }) {
  const pct = cap > 0 ? Math.min(100, (spent / cap) * 100) : 0;
  return (
    <div className="spend" title={`${pct.toFixed(1)}% of the cap used`}>
      <div className="spend-track">
        <div className={`spend-fill ${pct >= 90 ? "spend-high" : ""}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="spend-label">
        {usd(spent)} of {usd(cap)}
      </span>
    </div>
  );
}
