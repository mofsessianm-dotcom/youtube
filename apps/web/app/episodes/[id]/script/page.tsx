import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '../../../../components/auto-refresh';
import { Badge } from '../../../../components/badge';
import { ScriptDecision } from '../../../../components/script-decision';
import { ScriptReview } from '../../../../components/script-review';
import { time } from '../../../../lib/format';
import { getScriptPage } from '../../../../lib/queries';

export const dynamic = 'force-dynamic';

function minutes(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export default async function ScriptPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ v?: string }>;
}) {
  const { id } = await params;
  const { v } = await searchParams;
  const data = await getScriptPage(id, v ? Number(v) : undefined);
  if (!data) notFound();
  const { episode, versions, approvals, script } = data;
  const running = /_running$/.test(episode.status) || episode.status === 'created';

  return (
    <>
      {running ? <AutoRefresh /> : null}
      <p className="small">
        <Link href={`/episodes/${episode.id}`}>← Episode</Link> ·{' '}
        <Link href={`/episodes/${episode.id}/research`}>Research</Link>
      </p>
      <h1>{episode.workingTitle}</h1>
      <p className="meta">
        <Badge status={episode.status} /> {episode.company ?? ''}
      </p>

      {!script ? (
        <p className="muted">No script yet. It appears here once script.draft has run.</p>
      ) : (
        <>
          {running ? (
            <div className="banner banner-busy">
              Working: <code>{episode.status.replace(/_running$/, '')}</code>. The page updates by
              itself.
            </div>
          ) : null}
          {!script.isLatest ? (
            <div className="banner banner-warn">
              You are viewing version {script.version.version}, not the latest (
              <Link href={`/episodes/${episode.id}/script`}>version {versions[0]!.version}</Link>
              ).
            </div>
          ) : null}
          {script.version.status === 'approved' ? (
            <div className="banner banner-ok">Approved: this is the episode&apos;s script.</div>
          ) : null}

          <p className="meta">
            Version {script.version.version} by {script.version.author} ·{' '}
            {script.lint.wordCount.toLocaleString('en-US')} words · about{' '}
            {minutes(script.lint.estimatedSeconds)} · cold open {script.lint.coldOpenSeconds} s ·
            title: <em>{script.body.workingTitle}</em>
          </p>

          <section className="panel lint" data-lint={script.lint.passed ? 'passed' : 'failed'}>
            <h2>
              Lint{' '}
              <Badge
                status={script.lint.passed ? 'succeeded' : 'failed'}
                label={script.lint.passed ? 'passed' : 'failed'}
              />
              {!script.lintFromGate ? <span className="tag">re-run for this view</span> : null}
            </h2>
            {script.lint.failures.length === 0 && script.lint.warnings.length === 0 ? (
              <p className="small muted">No issues.</p>
            ) : (
              <ul className="issues">
                {script.lint.failures.map((i, n) => (
                  <li key={`f${n}`} className="issue-fail" data-rule={i.rule}>
                    <span className="badge badge-bad">{i.rule}</span> {i.message}
                    {i.paragraphId ? (
                      <>
                        {' '}
                        <a href={`#${i.paragraphId}`}>{i.paragraphId}</a>
                      </>
                    ) : null}
                  </li>
                ))}
                {script.lint.warnings.map((i, n) => (
                  <li key={`w${n}`} className="issue-warn" data-rule={i.rule}>
                    <span className="badge badge-warn">{i.rule}</span> {i.message}
                    {i.paragraphId ? (
                      <>
                        {' '}
                        <a href={`#${i.paragraphId}`}>{i.paragraphId}</a>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {script.awaiting && script.isLatest ? (
            <ScriptDecision episodeId={episode.id} lintPassed={script.lint.passed} />
          ) : null}

          <ScriptReview
            key={script.version.id}
            episodeId={episode.id}
            versionId={script.version.id}
            body={script.body}
            claims={script.claims}
            lint={script.lint}
            editable={script.editable}
          />
        </>
      )}

      {versions.length > 0 ? (
        <section>
          <h2>Versions</h2>
          <table>
            <thead>
              <tr>
                <th>Version</th>
                <th>Author</th>
                <th>Status</th>
                <th className="num">Words</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((ver) => (
                <tr key={ver.id} data-version={ver.version}>
                  <td>
                    <Link href={`/episodes/${episode.id}/script?v=${ver.version}`}>
                      v{ver.version}
                    </Link>
                  </td>
                  <td>{ver.author}</td>
                  <td>
                    <Badge status={ver.status} />
                  </td>
                  <td className="num">{ver.wordCount.toLocaleString('en-US')}</td>
                  <td className="small">{time(ver.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      {approvals.length > 0 ? (
        <section>
          <h2>Your decisions</h2>
          <ul>
            {approvals.map((a) => (
              <li key={a.id}>
                <Badge status={a.decision} /> {time(a.decidedAt)}
                {a.notes ? <blockquote className="small">{a.notes}</blockquote> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
