'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { postJson } from './post-button';

/** Raise the cost cap (optional) and resume a paused or failed episode. */
export function ResumeForm({ episodeId, capUsd }: { episodeId: string; capUsd: number }) {
  const router = useRouter();
  const [cap, setCap] = useState(String(capUsd));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="row"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        const value = Number(cap);
        postJson(`/api/episodes/${episodeId}/resume`, value > capUsd ? { costCapUsd: value } : {})
          .then(() => router.refresh())
          .catch((err: Error) => setError(err.message))
          .finally(() => setBusy(false));
      }}
    >
      <label>
        Cost cap (USD){' '}
        <input
          className="num-input"
          type="number"
          min={capUsd}
          step="0.5"
          value={cap}
          onChange={(e) => setCap(e.target.value)}
        />
      </label>
      <button className="btn btn-primary" type="submit" disabled={busy}>
        {busy ? 'Resuming…' : 'Resume'}
      </button>
      {error ? <span className="form-error">{error}</span> : null}
    </form>
  );
}
