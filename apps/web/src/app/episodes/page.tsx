import Link from "next/link";
import { listEpisodeSummaries } from "@tbbe/core";
import { AutoRefresh } from "@/components/auto-refresh";
import { SpendBar } from "@/components/spend-bar";
import { StatusBadge } from "@/components/status-badge";
import { when } from "@/lib/format";
import { services } from "@/lib/services";
import { startDemoRun } from "../actions";

export const dynamic = "force-dynamic";

export default async function EpisodesPage() {
  const episodes = await listEpisodeSummaries(services().db);
  const busy = episodes.some((e) => e.status === "running" || e.status === "draft");

  return (
    <>
      <div className="page-head">
        <h1>Episodes</h1>
        <AutoRefresh active={busy} />
      </div>

      {episodes.length === 0 ? (
        <p className="empty">No episodes yet. Start a milestone 0 demo run below.</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Episode</th>
              <th>Pipeline</th>
              <th>Status</th>
              <th>Current stage</th>
              <th>Spend</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody>
            {episodes.map((e) => (
              <tr key={e.id}>
                <td>
                  <Link href={`/episodes/${e.id}`}>{e.workingTitle}</Link>
                  <div className="sub">{e.slug}</div>
                </td>
                <td>{e.pipeline}</td>
                <td>
                  <StatusBadge status={e.status} />
                </td>
                <td className="mono">{e.currentStage ?? "—"}</td>
                <td>
                  <SpendBar spent={e.spentUsd} cap={e.costCapUsd} />
                </td>
                <td className="sub">{when(e.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <section className="card">
        <h2>Milestone 0 demo run</h2>
        <p className="sub">
          Runs three dummy stages. B fails once and retries; C runs for a while so you can stop the worker
          mid-stage and watch it resume. Needs the worker running with INCLUDE_TEST_STAGES=1.
        </p>
        <form action={startDemoRun} className="form-row">
          <label>
            <input type="checkbox" name="failFirstAttempt" defaultChecked /> B fails on its first attempt
          </label>
          <label>
            C runs for <input type="number" name="cSleepSec" defaultValue={15} min={0} max={600} /> s
          </label>
          <label>
            Spend cap $<input type="number" name="costCapUsd" defaultValue={10} min={0.001} step="0.001" />
          </label>
          <label>
            C&apos;s estimate $<input type="number" name="cChargeEstimateUsd" defaultValue={0.001} min={0} step="0.001" />
          </label>
          <button type="submit">Start demo run</button>
        </form>
      </section>
    </>
  );
}
