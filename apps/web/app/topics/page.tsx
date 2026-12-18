import Link from 'next/link';
import { AutoRefresh } from '../../components/auto-refresh';
import { Badge } from '../../components/badge';
import { PostButton } from '../../components/post-button';
import { TopicSearchForm } from '../../components/topic-search-form';
import { time } from '../../lib/format';
import { getTopicsPage, type ShortlistEntry } from '../../lib/queries';
import { services } from '../../lib/server';

export const dynamic = 'force-dynamic';

const MEASURES = [
  ['demand', 'Demand'],
  ['gap', 'Gap'],
  ['sourceability', 'Sourceability'],
  ['story', 'Story'],
  ['evergreen', 'Evergreen'],
] as const;

function SourceabilitySummary({ s }: { s: Record<string, unknown> }) {
  if (s.method === 'edgar') {
    const latest = s.latestAnnualReport as { form: string; filingDate: string } | null;
    return (
      <p className="small">
        Public company on EDGAR: <strong>{String(s.name)}</strong> (CIK {String(s.cik)}),{' '}
        {String(s.annualReports)} annual reports in recent filings
        {latest ? `, latest ${latest.form} filed ${latest.filingDate}` : ''}.
      </p>
    );
  }
  if (s.method === 'web') {
    const sources = (s.sources as { url: string; title: string; tier: number }[]) ?? [];
    return (
      <div className="small">
        Quick search found {String(s.tier1)} tier 1 and {String(s.tier2)} tier 2 sources:
        <ul>
          {sources.map((src) => (
            <li key={src.url}>
              <span className="tag">tier {src.tier}</span>{' '}
              <a href={src.url} target="_blank" rel="noreferrer">
                {src.title}
              </a>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return <p className="small muted">Not searched (ranked below the search cut-off).</p>;
}

function Candidate({ episodeId, c }: { episodeId: string; c: ShortlistEntry }) {
  return (
    <article className="panel candidate" data-candidate={c.id}>
      <header className="candidate-head">
        <span className="rank">#{c.rank}</span>
        <div>
          <h3>
            {c.company}
            {c.ticker ? <span className="tag">{c.ticker}</span> : null}
          </h3>
          <p className="muted">{c.angle}</p>
        </div>
        <div className="candidate-total" title="Weighted total (0-10)">
          {c.total.toFixed(2)}
        </div>
      </header>
      <p>{c.logline}</p>
      <p className="small">
        <strong>Decisive moment:</strong> {c.decisiveMoment}
      </p>
      <div className="scores">
        {MEASURES.map(([key, label]) => (
          <div key={key} className="score" data-measure={key}>
            <span className="small muted">{label}</span>
            <span className="bar">
              <span className="bar-fill" style={{ width: `${c.scores[key] * 10}%` }} />
            </span>
            <span className="small">{c.scores[key].toFixed(1)}</span>
          </div>
        ))}
      </div>
      <details>
        <summary>
          Competing videos (median outlier ratio{' '}
          {c.medianOutlierRatio === null ? 'n/a' : `${c.medianOutlierRatio.toFixed(2)}×`})
        </summary>
        <table>
          <thead>
            <tr>
              <th>Video</th>
              <th>Channel</th>
              <th className="num">Views</th>
              <th className="num">Outlier ratio</th>
              <th>Published</th>
            </tr>
          </thead>
          <tbody>
            {c.videos.map((v) => (
              <tr key={v.videoId} className={v.relevant ? '' : 'dim'}>
                <td>
                  <a href={v.url} target="_blank" rel="noreferrer">
                    {v.title}
                  </a>
                  {v.counted ? <span className="tag">counted</span> : null}
                  {!v.relevant ? <span className="tag">not relevant</span> : null}
                </td>
                <td>{v.channelTitle}</td>
                <td className="num">{v.views.toLocaleString('en-US')}</td>
                <td className="num">
                  {v.outlierRatio === null ? '—' : `${v.outlierRatio.toFixed(2)}×`}
                </td>
                <td className="small">{v.publishedAt.slice(0, 10)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      <SourceabilitySummary s={c.sourceability} />
      {c.storyNotes ? (
        <p className="small muted">
          Story: {c.storyNotes.decisiveMoment} {c.storyNotes.stakes} {c.storyNotes.surprisingNumber}{' '}
          {c.storyNotes.clearOutcome}
        </p>
      ) : null}
      <PostButton
        url={`/api/episodes/${episodeId}/gate`}
        body={{ gate: 'gate.topic', decision: 'approved', payload: { candidateId: c.id } }}
        label="Pick this topic"
        className="btn btn-primary"
        confirm={`Pick "${c.company}: ${c.angle}"? Research and scripting start, and spend money in live mode.`}
        goTo={`/episodes/${episodeId}`}
      />
    </article>
  );
}

export default async function TopicsPage() {
  const { searching, shortlists } = await getTopicsPage();
  const seedThemes = services().config.scoring.seedThemes;
  return (
    <>
      <AutoRefresh intervalMs={4000} />
      <h1>Topics</h1>
      <section>
        <h2>Start a topic search</h2>
        <TopicSearchForm seedThemes={seedThemes} />
      </section>

      {searching.length > 0 ? (
        <section>
          <h2>Searches in progress</h2>
          <ul>
            {searching.map((e) => (
              <li key={e.id}>
                <Link href={`/episodes/${e.id}`}>{e.workingTitle}</Link> <Badge status={e.status} />{' '}
                <span className="small muted">{time(e.createdAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section>
        <h2>Shortlists waiting for your pick</h2>
        {shortlists.length === 0 ? <p className="muted">None right now.</p> : null}
        {shortlists.map(({ episode, entries, rejected, total }) => (
          <div key={episode.id} className="shortlist" data-episode={episode.id}>
            <p>
              <Link href={`/episodes/${episode.id}`}>{episode.workingTitle}</Link>{' '}
              <span className="small muted">
                {total} proposed, {rejected} rejected as repeats, top {entries.length} below.
              </span>{' '}
              <PostButton
                url={`/api/episodes/${episode.id}/gate`}
                body={{ gate: 'gate.topic', decision: 'rejected' }}
                label="Reject all"
                className="btn btn-danger"
                confirm="Reject this whole shortlist? The episode ends as rejected."
              />
            </p>
            {entries.map((c) => (
              <Candidate key={c.id} episodeId={episode.id} c={c} />
            ))}
          </div>
        ))}
      </section>
    </>
  );
}
