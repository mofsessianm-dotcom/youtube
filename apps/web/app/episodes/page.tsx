import Link from 'next/link';
import { AutoRefresh } from '../../components/auto-refresh';
import { Badge, SpendBar } from '../../components/badge';
import { time, usd } from '../../lib/format';
import { listEpisodes } from '../../lib/queries';

export const dynamic = 'force-dynamic';

export default async function EpisodesPage() {
  const episodes = await listEpisodes();
  return (
    <>
      <AutoRefresh />
      <h1>Episodes</h1>
      {episodes.length === 0 ? (
        <p className="muted">
          No episodes yet. Run <code>pnpm demo:m0</code> to start the selftest episodes.
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Episode</th>
              <th>Pipeline</th>
              <th>Status</th>
              <th>Current stage</th>
              <th>Spend / cap</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody>
            {episodes.map((e) => (
              <tr key={e.id} data-episode={e.slug}>
                <td>
                  <Link href={`/episodes/${e.id}`}>{e.workingTitle}</Link>
                  <div className="muted small">{e.slug}</div>
                </td>
                <td>{e.pipeline}</td>
                <td>
                  <Badge status={e.status} />
                </td>
                <td>
                  <code>{e.currentStage ?? '—'}</code>
                </td>
                <td>
                  <div className="spend">
                    <SpendBar spent={e.spentUsd.toNumber()} cap={e.capUsd.toNumber()} />
                    <span>
                      {usd(e.spentUsd)} / {usd(e.capUsd, 2)}
                    </span>
                    {e.heldUsd.toNumber() > 0 ? (
                      <div className="muted small">{usd(e.heldUsd)} in flight</div>
                    ) : null}
                  </div>
                </td>
                <td className="small">{time(e.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
