export function usd(value: number): string {
  if (value === 0) return "$0.00";
  return value < 1 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

export function when(date: Date | null | undefined): string {
  if (!date) return "—";
  return `${date.toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

export function duration(start: Date | null, end: Date | null): string {
  if (!start) return "—";
  const ms = (end ?? new Date()).getTime() - start.getTime();
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 100) / 10;
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

export function label(status: string): string {
  return status.replace(/_/g, " ");
}
