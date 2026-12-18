import Link from "next/link";
import { notFound } from "next/navigation";
import { getEpisodeDetail } from "@tbbe/core";
import { AutoRefresh } from "@/components/auto-refresh";
import { SpendBar } from "@/components/spend-bar";
import { StatusBadge } from "@/components/status-badge";
import { duration, usd, when } from "@/lib/format";
import { services } from "@/lib/services";
import { episodeAction } from "../../actions";

export const dynamic = "force-dynamic";

export default async function EpisodePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const detail = await getEpisodeDetail(services().db, id);
  if (!detail) notFound();
  const { episode, timeline, runs, costs, approvals, spentUsd } = detail;
  const busy = episode.status === "running" || episode.status === "draft";

  return (
    <>
      <p className="crumbs">
        <Link href="/episodes">Episodes</Link> / {episode.slug}
      </p>
      <div className="page-head">
        <h1>{episode.workingTitle}</h1>
        <StatusBadge status={episode.status} />
        <AutoRefresh active={busy} />
      </div>

      <div className="facts">
        <div>
          <span className="sub">Pipeline</span>
          <span>{episode.pipeline}</span>
        </div>
        <div>
          <span className="sub">Current stage</span>
          <span className="mono">{episode.currentStage ?? "—"}</span>
        </div>
        <div>
          <span className="sub">Spend</span>
          <SpendBar spent={spentUsd} cap={episode.costCapUsd} />
        </div>
        <div>
          <span className="sub">Run</span>
          <span>#{episode.runToken}</span>
        </div>
      </div>

      {episode.lastError && <p className="alert">{episode.lastError}</p>}

      <form action={episodeAction} className="actions">
        <input type="hidden" name="episodeId" value={episode.id} />
        <button type="submit" name="action" value="resume" title="Queue the first stage that hasn't finished">
          Resume
        </button>
        <button type="submit" name="action" value="rerun" className="secondary" title="Start from the top; finished stages are reused">
          Re-run from start
        </button>
      </form>

      <h2>Stages</h2>
      <ol className="timeline">
        {timeline.map((t) => (
          <li key={t.stage} className={`step step-${t.status}`}>
            <span className="mono">{t.stage}</span>
            <StatusBadge status={t.status} />
            {t.attempt > 0 && <span className="sub">attempt {t.attempt}</span>}
          </li>
        ))}
      </ol>

      <h2>Runs</h2>
      {runs.length === 0 ? (
        <p className="empty">No stage has run yet.</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Stage</th>
              <th>Status</th>
              <th>Attempts</th>
              <th>Started</th>
              <th>Took</th>
              <th>Output</th>
              <th>Error</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td className="mono">{r.stage}</td>
                <td>
                  <StatusBadge status={r.status} />
                </td>
                <td>{r.attempt}</td>
                <td className="sub">{when(r.startedAt)}</td>
                <td>{duration(r.startedAt, r.finishedAt)}</td>
                <td>
                  {r.outputRef ? (
                    <a href={`/api/outputs?key=${encodeURIComponent(r.outputRef)}`} target="_blank" rel="noreferrer">
                      view
                    </a>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="error">{r.error ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>Costs</h2>
      {costs.length === 0 ? (
        <p className="empty">Nothing spent yet.</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>When</th>
              <th>Provider</th>
              <th>Model</th>
              <th>Unit</th>
              <th>Quantity</th>
              <th>Cost</th>
            </tr>
          </thead>
          <tbody>
            {costs.map((c) => (
              <tr key={c.id}>
                <td className="sub">{when(c.createdAt)}</td>
                <td>{c.provider}</td>
                <td>{c.model ?? "—"}</td>
                <td>{c.unit}</td>
                <td>{c.quantity.toLocaleString("en-US")}</td>
                <td>{usd(c.usd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {approvals.length > 0 && (
        <>
          <h2>Approvals</h2>
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Checkpoint</th>
                <th>Decision</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {approvals.map((a) => (
                <tr key={a.id}>
                  <td className="sub">{when(a.decidedAt)}</td>
                  <td>{a.gate}</td>
                  <td>
                    <StatusBadge status={a.decision} />
                  </td>
                  <td>{a.notes ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}
