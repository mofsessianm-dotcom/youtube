import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge } from '../../../../components/badge';
import { time } from '../../../../lib/format';
import { getResearchPage } from '../../../../lib/queries';

export const dynamic = 'force-dynamic';

const TIER_NOTES: Record<number, string> = {
  1: 'Primary: filings, court records, official statistics, the company’s own statements',
  2: 'Established reporting: wire services, major outlets, trade press',
  3: 'Other: context only, never enough alone for a number, date or allegation',
};

export default async function ResearchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await getResearchPage(id);
  if (!data) notFound();
  const { episode, plan, collect, tiers, scriptVersion } = data;

  return (
    <>
      <p className="small">
        <Link href={`/episodes/${episode.id}`}>← Episode</Link> ·{' '}
        <Link href={`/episodes/${episode.id}/script`}>Script</Link>
      </p>
      <h1>Research: {episode.workingTitle}</h1>
      <p className="meta">
        <Badge status={episode.status} /> {episode.company ?? ''}
      </p>

      {collect ? (
        <p className="meta" data-research-counts>
          {collect.counts.sources} sources ({collect.counts.tier1} tier 1, {collect.counts.tier2}{' '}
          tier 2, {collect.counts.tier3} tier 3) · {collect.counts.excerpts} verbatim excerpts ·{' '}
          {collect.isPublic ? `public company, CIK ${collect.cik}` : 'not an SEC filer'}
          {collect.rejectedQuotes > 0
            ? ` · ${collect.rejectedQuotes} quotes rejected as not verbatim (never stored)`
            : ''}
          {scriptVersion ? ` · “cited by” refers to script version ${scriptVersion}` : ''}
        </p>
      ) : (
        <p className="muted">No sources yet: research.collect hasn&apos;t finished.</p>
      )}

      {plan ? (
        <section>
          <h2>Research plan</h2>
          <details>
            <summary>{plan.questions.length} questions across the six beats</summary>
            <ol className="small">
              {plan.questions.map((q) => (
                <li key={q.id}>
                  <span className="tag">{q.beat}</span> {q.question}
                </li>
              ))}
            </ol>
            {plan.primarySources.length > 0 ? (
              <>
                <h3 className="small">Primary sources to look for</h3>
                <ul className="small">
                  {plan.primarySources.map((s, i) => (
                    <li key={i}>
                      <span className="tag">{s.kind}</span> {s.description}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </details>
        </section>
      ) : null}

      {tiers.map(({ tier, sources }) => (
        <section key={tier} data-tier={tier}>
          <h2>
            Tier {tier} ({sources.length})
          </h2>
          <p className="small muted">{TIER_NOTES[tier]}</p>
          {sources.map((s) => (
            <article key={s.id} className="panel source" data-source={s.id}>
              <header>
                <a href={s.url} target="_blank" rel="noreferrer">
                  <strong>{s.title}</strong>
                </a>
                <div className="small muted">
                  <span className="tag">{s.kind}</span> {s.publisher ?? ''}
                  {s.publishedAt
                    ? ` · published ${s.publishedAt.toISOString().slice(0, 10)}`
                    : ''}{' '}
                  · retrieved {time(s.accessedAt)} ·{' '}
                  <a href={s.snapshotUrl} target="_blank" rel="noreferrer">
                    snapshot
                  </a>{' '}
                  <code title={s.contentHash}>sha256 {s.contentHash.slice(0, 12)}…</code>
                </div>
              </header>
              <ul className="excerpts">
                {s.excerpts.map((e) => (
                  <li key={e.id} data-excerpt={e.id}>
                    <blockquote>{e.text}</blockquote>
                    <span className="small muted">{e.locator}</span>
                    {e.citedBy.length > 0 ? (
                      <span className="small"> · cited by {e.citedBy.join(', ')}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </section>
      ))}
    </>
  );
}
