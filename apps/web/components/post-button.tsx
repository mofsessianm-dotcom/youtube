'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** POSTs JSON to a dashboard API route, then refreshes (or navigates). Shows the error if any. */
export async function postJson(url: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || data.ok === false) {
    throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${response.status}`);
  }
  return data;
}

export function PostButton({
  url,
  body,
  label,
  confirm,
  className,
  goTo,
}: {
  url: string;
  body: unknown;
  label: string;
  confirm?: string;
  className?: string;
  goTo?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="post-button">
      <button
        type="button"
        className={className ?? 'btn'}
        disabled={busy}
        onClick={() => {
          void (async () => {
            if (confirm && !window.confirm(confirm)) return;
            setBusy(true);
            setError(null);
            try {
              await postJson(url, body);
              if (goTo) router.push(goTo);
              router.refresh();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          })();
        }}
      >
        {busy ? 'Working…' : label}
      </button>
      {error ? <span className="form-error">{error}</span> : null}
    </span>
  );
}
