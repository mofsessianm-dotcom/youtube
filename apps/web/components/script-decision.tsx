'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { postJson } from './post-button';

/** Approve (only once lint passes), request changes with notes, or reject the script. */
export function ScriptDecision({
  episodeId,
  lintPassed,
}: {
  episodeId: string;
  lintPassed: boolean;
}) {
  const router = useRouter();
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function decide(decision: 'approved' | 'changes_requested' | 'rejected', confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(true);
    setError(null);
    postJson(`/api/episodes/${episodeId}/gate`, {
      gate: 'gate.script',
      decision,
      ...(decision === 'changes_requested' ? { notes } : {}),
    })
      .then(() => {
        setNotes('');
        router.refresh();
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  }

  return (
    <div className="panel decision" data-gate="gate.script">
      <div className="row">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !lintPassed}
          title={
            lintPassed ? undefined : 'Lint must pass first: edit the script or request changes'
          }
          onClick={() => decide('approved', 'Approve this version of the script?')}
        >
          Approve script
        </button>
        <button
          type="button"
          className="btn btn-danger"
          disabled={busy}
          onClick={() => decide('rejected', 'Reject the script? The episode ends as rejected.')}
        >
          Reject
        </button>
        {!lintPassed ? (
          <span className="small muted">Approve unlocks once lint passes.</span>
        ) : null}
      </div>
      <label className="form">
        <span className="small">
          Request changes: say what to change. The script is revised with your notes and checked
          again; research and the draft are reused.
        </span>
        <textarea
          rows={3}
          value={notes}
          maxLength={5000}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="e.g. The cold open buries the hook: start with the 1997 decision."
        />
      </label>
      <div className="row">
        <button
          type="button"
          className="btn"
          disabled={busy || notes.trim() === ''}
          onClick={() => decide('changes_requested')}
        >
          Request changes
        </button>
        {error ? <span className="form-error">{error}</span> : null}
      </div>
    </div>
  );
}
