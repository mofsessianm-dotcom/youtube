import { label } from "@/lib/format";

const TONE: Record<string, string> = {
  succeeded: "good",
  completed: "good",
  running: "busy",
  queued: "busy",
  draft: "muted",
  not_started: "muted",
  waiting: "attention",
  awaiting_topic_approval: "attention",
  awaiting_script_approval: "attention",
  awaiting_final_approval: "attention",
  paused_budget: "warn",
  failed: "bad",
  canceled: "muted",
};

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge badge-${TONE[status] ?? "muted"}`}>{label(status)}</span>;
}
