'use client';

import type { BeatId, ScriptBody } from '@tbbe/core';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import type { LintView, ScriptClaimView } from '../lib/queries';
import { segmentParagraph, verdictTone } from '../lib/script-view';
import { postJson } from './post-button';

const BEAT_LABELS: Record<BeatId, string> = {
  cold_open: 'Cold open',
  context: 'Context',
  decision: 'Decision',
  consequences: 'Consequences',
  turn: 'Turn',
  meaning: 'Meaning',
};

function VerdictBadge({ verdict }: { verdict: string | undefined }) {
  return (
    <span className={`badge badge-${verdictTone(verdict)}`} data-verdict={verdict ?? 'missing'}>
      {verdict ?? 'no claim'}
    </span>
  );
}

function ClaimDetail({
  claim,
  claimKey,
}: {
  claim: ScriptClaimView | undefined;
  claimKey: string;
}) {
  if (!claim) {
    return (
      <div className="claim-detail" data-claim={claimKey}>
        <h3>
          <code>{claimKey}</code> <VerdictBadge verdict={undefined} />
        </h3>
        <p className="small">This marker points at no claim. Remove it or edit the sentence.</p>
      </div>
    );
  }
  return (
    <div className="claim-detail" data-claim={claim.key}>
      <h3>
        <code>{claim.key}</code> <VerdictBadge verdict={claim.verdict} />{' '}
        <span className="tag">{claim.type}</span>
      </h3>
      <p>{claim.text}</p>
      {claim.requiredSources > 1 ? (
        <p className="small muted">
          Needs {claim.requiredSources} independent sources (an allegation), one of them tier 1 or
          2.
        </p>
      ) : null}
      {claim.verifierNote ? (
        <p className="small">
          <strong>Checker:</strong> {claim.verifierNote}
        </p>
      ) : null}
      {claim.suggestedCorrection ? (
        <p className="small">
          <strong>Suggested correction:</strong> {claim.suggestedCorrection}
        </p>
      ) : null}
      <h4>Evidence ({claim.excerpts.length})</h4>
      {claim.excerpts.map((e) => (
        <figure key={e.id} className="excerpt">
          <blockquote>{e.text}</blockquote>
          <figcaption className="small">
            <span className={`tag tier-${e.source.tier}`}>tier {e.source.tier}</span>{' '}
            <a href={e.source.url} target="_blank" rel="noreferrer">
              {e.source.title}
            </a>
            {e.source.publisher ? ` · ${e.source.publisher}` : ''}
            {e.source.publishedAt ? ` · ${e.source.publishedAt}` : ''} · {e.locator} ·{' '}
            <a href={e.source.snapshotUrl} target="_blank" rel="noreferrer">
              snapshot
            </a>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

/**
 * The script with each claim's sentence highlighted by its verdict. Clicking one shows its
 * evidence. When the script waits for approval, Edit turns paragraphs and claim texts into
 * fields; saving creates a new version and re-checks only what changed.
 */
export function ScriptReview({
  episodeId,
  versionId,
  body,
  claims,
  lint,
  editable,
}: {
  episodeId: string;
  versionId: string;
  body: ScriptBody;
  claims: ScriptClaimView[];
  lint: LintView;
  editable: boolean;
}) {
  const router = useRouter();
  const byKey = useMemo(() => new Map(claims.map((c) => [c.key, c])), [claims]);
  const flagged = useMemo(
    () => new Set(lint.failures.flatMap((i) => (i.paragraphId ? [i.paragraphId] : []))),
    [lint],
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [paragraphs, setParagraphs] = useState<Record<string, string>>({});
  const [claimTexts, setClaimTexts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  const allParagraphs = body.beats.flatMap((b) => b.paragraphs);
  const changedParagraphs = allParagraphs
    .filter((p) => paragraphs[p.id] !== undefined && paragraphs[p.id] !== p.text)
    .map((p) => ({ id: p.id, text: paragraphs[p.id]! }));
  const changedClaims = body.claims
    .filter((c) => claimTexts[c.id] !== undefined && claimTexts[c.id] !== c.text)
    .map((c) => ({ id: c.id, text: claimTexts[c.id]! }));

  function cancel() {
    setEditing(false);
    setParagraphs({});
    setClaimTexts({});
    setMessage(null);
  }

  function save() {
    if (changedParagraphs.length === 0 && changedClaims.length === 0) {
      setMessage({ error: false, text: 'Nothing changed.' });
      return;
    }
    setBusy(true);
    setMessage(null);
    postJson(`/api/episodes/${episodeId}/script`, {
      basedOnVersionId: versionId,
      paragraphs: changedParagraphs,
      claims: changedClaims,
    })
      .then((result) => {
        if (result.saved === null) {
          setMessage({ error: false, text: 'Nothing changed.' });
          return;
        }
        cancel();
        router.refresh();
      })
      .catch((e: Error) => setMessage({ error: true, text: e.message }))
      .finally(() => setBusy(false));
  }

  return (
    <div className="script-layout">
      <div className="script-text">
        {editable ? (
          <div className="row edit-bar">
            {editing ? (
              <>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>
                  {busy ? 'Saving…' : 'Save as new version'}
                </button>
                <button type="button" className="btn" disabled={busy} onClick={cancel}>
                  Cancel
                </button>
                <span className="small muted">
                  {changedParagraphs.length} paragraphs, {changedClaims.length} claims changed
                </span>
              </>
            ) : (
              <button type="button" className="btn" onClick={() => setEditing(true)}>
                Edit script
              </button>
            )}
            {message ? (
              <span className={message.error ? 'form-error' : 'small'}>{message.text}</span>
            ) : null}
          </div>
        ) : null}
        {editing ? (
          <p className="small muted">
            Markers like <code>[[c:c3]]</code> tie a sentence to a claim and its evidence: keep them
            on factual sentences, or delete one to drop that claim. New facts can&apos;t be added
            here, because they need research first. Saving re-checks the changed claims, then lint
            runs again.
          </p>
        ) : null}

        {body.beats.map((beat) => (
          <section key={beat.id} className="beat" data-beat={beat.id}>
            <h2>
              {BEAT_LABELS[beat.id]}: {beat.chapterTitle}
            </h2>
            {beat.paragraphs.map((p) => (
              <div
                key={p.id}
                id={p.id}
                className={`para ${flagged.has(p.id) ? 'para-flagged' : ''}`}
                data-paragraph={p.id}
              >
                <div className="para-meta small muted">
                  <code>{p.id}</code> · {p.estSeconds} s{p.factual ? ' · factual' : ''}
                  {p.hook ? ' · question/reveal' : ''}
                </div>
                {editing ? (
                  <textarea
                    className="para-edit"
                    aria-label={`Paragraph ${p.id}`}
                    rows={Math.max(3, Math.ceil(p.text.length / 90))}
                    value={paragraphs[p.id] ?? p.text}
                    onChange={(e) => setParagraphs({ ...paragraphs, [p.id]: e.target.value })}
                  />
                ) : (
                  <p className="para-text">
                    {segmentParagraph(p.text).map((s, i) => {
                      if (s.kind === 'text') return <span key={i}>{s.text}</span>;
                      const tone = verdictTone(byKey.get(s.claimId)?.verdict);
                      if (s.kind === 'claimed') {
                        return (
                          <span
                            key={i}
                            className={`claimed claimed-${tone} ${selected === s.claimId ? 'claimed-active' : ''}`}
                            onClick={() => setSelected(s.claimId)}
                          >
                            {s.text}
                          </span>
                        );
                      }
                      return (
                        <button
                          key={i}
                          type="button"
                          className={`marker marker-${tone}`}
                          data-marker={s.claimId}
                          onClick={() => setSelected(s.claimId)}
                        >
                          {s.claimId}
                        </button>
                      );
                    })}
                  </p>
                )}
                <div className="para-visual small muted">Visual: {p.visualIntent}</div>
              </div>
            ))}
          </section>
        ))}

        {editing ? (
          <section>
            <h2>Claim texts</h2>
            {body.claims.map((c) => (
              <label key={c.id} className="claim-edit">
                <code>{c.id}</code>
                <input
                  className="text"
                  value={claimTexts[c.id] ?? c.text}
                  onChange={(e) => setClaimTexts({ ...claimTexts, [c.id]: e.target.value })}
                />
              </label>
            ))}
          </section>
        ) : null}
      </div>

      <aside className="claim-panel panel">
        {selected ? (
          <>
            <ClaimDetail claim={byKey.get(selected)} claimKey={selected} />
            <button type="button" className="btn" onClick={() => setSelected(null)}>
              All claims
            </button>
          </>
        ) : (
          <>
            <p className="small muted">
              Click a highlighted sentence or a claim chip to see its evidence.
            </p>
            <ul className="claim-list">
              {claims.map((c) => (
                <li key={c.key}>
                  <button type="button" className="link" onClick={() => setSelected(c.key)}>
                    <code>{c.key}</code>
                  </button>{' '}
                  <VerdictBadge verdict={c.verdict} /> <span className="small">{c.text}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </aside>
    </div>
  );
}
