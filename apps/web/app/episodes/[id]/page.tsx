import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '../../../components/auto-refresh';
import { Badge, SpendBar } from '../../../components/badge';
import { ResumeForm } from '../../../components/resume-form';
import { CLAUDE_TARGET_USD, duration, short, time, usd } from '../../../lib/format';
import { getEpisodeDetail, runState } from '../../../lib/queries';

export const dynamic = 'force-dynamic';

export default async function EpisodePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const detail = await getEpisodeDetail(id);
  if (!detail) notFound();
  const {
    episode,
    timeline,
    runs,
    costEntries,
    approvals,
    costs,
    hasResearch,
    hasScript,
    spentUsd,
    heldUsd,
    pausedReason,
  } = detail;
  const runById = new Map(runs.map((r) => [r.id, r]));

  return (
    <>
      <AutoRefresh />
      <p className="small">
        <Link href="/episodes">← Episodes</Link>
      </p>
      <h1>{episode.workingTitle}</h1>
      <p className="meta">
        <Badge status={episode.status} /> <code>{episode.slug}</code> · pipeline{' '}
        <code>{episode.pipeline}</code> · created {time(episode.createdAt)}
      </p>
      {hasResearch || hasScript ? (
        <p className="row page-links">
          {hasResearch ? <Link href={`/episodes/${episode.id}/research`}>Research</Link> : null}
          {hasScript ? <Link href={`/episodes/${episode.id}/script`}>Script</Link> : null}
        </p>
      ) : null}

      {pausedReason ? (
        <div className="banner banner-warn" role="alert">
          <strong>Paused: budget cap reached.</strong> {pausedReason}
        </div>
      ) : null}
      {episode.status === 'awaiting_topic_approval' ? (
        <div className="banner banner-warn">
          The shortlist is ready: <Link href="/topics">pick a topic</Link>.
        </div>
      ) : null}
      {episode.status === 'awaiting_script_approval' ? (
        <div className="banner banner-warn">
          The script is ready for review:{' '}
          <Link href={`/episodes/${episode.id}/script`}>read, edit and approve it</Link>.
        </div>
      ) : null}
      {episode.status === 'paused_budget' || episode.status.endsWith('_failed') ? (
        <div className="panel">
          <p className="small">
            {episode.status === 'paused_budget'
              ? 'Raise the cap, then resume: finished stages are reused, only the paused stage runs.'
              : 'Resume re-runs the failed stage (after fixing its cause); finished stages are reused.'}
          </p>
          <ResumeForm episodeId={episode.id} capUsd={episode.costCapUsd.toNumber()} />
        </div>
      ) : null}

      <section>
        <h2>Spend</h2>
        <p className="spend">
          <SpendBar spent={spentUsd.toNumber()} cap={episode.costCapUsd.toNumber()} />
          <span>
            {usd(spentUsd)} spent of {usd(episode.costCapUsd, 2)} cap
          </span>
          {heldUsd.toNumber() > 0 ? (
            <span className="muted"> · {usd(heldUsd)} in flight</span>
          ) : null}
        </p>
        {costs.stages.length > 0 ? (
          <>
            <p className="small" data-claude-spend={costs.claudeUsd.toFixed(6)}>
              Claude spend: <strong>{usd(costs.claudeUsd, 4)}</strong>{' '}
              <span className={costs.claudeUsd <= CLAUDE_TARGET_USD ? 'muted' : 'form-error'}>
                (target under {usd(CLAUDE_TARGET_USD, 2)})
              </span>
            </p>
            <table className="stage-costs">
              <thead>
                <tr>
                  <th>Stage</th>
                  <th className="num">Entries</th>
                  <th className="num">Claude</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {costs.stages.map((c) => (
                  <tr key={c.stage} data-stage-cost={c.stage}>
                    <td>
                      <code>{c.stage}</code>
                    </td>
                    <td className="num">{c.entries}</td>
                    <td className="num">{usd(c.claudeUsd, 4)}</td>
                    <td className="num">{usd(c.usd, 4)}</td>
                  </tr>
                ))}
                <tr className="total">
                  <td colSpan={2}>Total</td>
                  <td className="num">{usd(costs.claudeUsd, 4)}</td>
                  <td className="num">{usd(spentUsd, 4)}</td>
                </tr>
              </tbody>
            </table>
          </>
        ) : null}
      </section>

      <section>
        <h2>Stage timeline</h2>
        <ol className="timeline">
          {timeline.map((t) => (
            <li key={t.stage} className={`step step-${t.state}`} data-stage={t.stage}>
              <code>{t.stage}</code> <Badge status={t.state} />
              {t.isGate ? <span className="tag">gate</span> : null}
              {t.paid ? <span className="tag">paid</span> : null}
              {!t.implemented ? <span className="tag">milestone {t.milestone}</span> : null}
              <div className="muted small">
                {t.executions} {t.executions === 1 ? 'execution' : 'executions'}
                {t.reuses > 0 ? `, reused ${t.reuses}×` : ''}
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section>
        <h2>Runs</h2>
        <table>
          <thead>
            <tr>
              <th>Stage</th>
              <th>Attempt</th>
              <th>Status</th>
              <th>Key</th>
              <th>Started</th>
              <th>Duration</th>
              <th>Error</th>
              <th>Output</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => {
              const original = r.reusedFromId ? runById.get(r.reusedFromId) : undefined;
              return (
                <tr key={r.id} data-run={r.id}>
                  <td>
                    <code>{r.stage}</code>
                  </td>
                  <td>{r.reusedFromId ? '—' : r.attempt}</td>
                  <td>
                    <Badge status={runState(r)} />
                    {original ? (
                      <div className="muted small">
                        output of attempt {original.attempt} ({short(original.id, 8)}), not run
                        again
                      </div>
                    ) : null}
                  </td>
                  <td title={r.idempotencyKey}>
                    <code className="small">{short(r.idempotencyKey)}</code>
                  </td>
                  <td className="small">{time(r.startedAt)}</td>
                  <td className="small">{duration(r.startedAt, r.finishedAt)}</td>
                  <td className="error">{r.error ?? ''}</td>
                  <td>
                    {r.outputRef ? (
                      <a href={`/api/storage/${r.outputRef}`}>output.json</a>
                    ) : r.inputRef ? (
                      <a className="muted" href={`/api/storage/${r.inputRef}`}>
                        input.json
                      </a>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section>
        <h2>Cost entries</h2>
        {costEntries.length === 0 ? (
          <p className="muted">No spend recorded.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Stage</th>
                <th>Provider</th>
                <th>Model</th>
                <th>Unit</th>
                <th className="num">Quantity</th>
                <th className="num">USD</th>
              </tr>
            </thead>
            <tbody>
              {costEntries.map((c) => (
                <tr key={c.id} data-cost-unit={c.unit}>
                  <td className="small">{time(c.createdAt)}</td>
                  <td>
                    <code>{c.stage ?? '—'}</code>
                  </td>
                  <td>{c.provider}</td>
                  <td>{c.model ?? '—'}</td>
                  <td>{c.unit}</td>
                  <td className="num">{c.quantity.toNumber().toLocaleString('en-US')}</td>
                  <td className="num">{usd(c.usd, 6)}</td>
                </tr>
              ))}
              <tr className="total">
                <td colSpan={6}>Total</td>
                <td className="num">{usd(spentUsd, 6)}</td>
              </tr>
            </tbody>
          </table>
        )}
      </section>

      {approvals.length > 0 ? (
        <section>
          <h2>Approvals</h2>
          <ul>
            {approvals.map((a) => (
              <li key={a.id}>
                {a.gate}: <Badge status={a.decision} /> {time(a.decidedAt)} {a.notes ?? ''}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
