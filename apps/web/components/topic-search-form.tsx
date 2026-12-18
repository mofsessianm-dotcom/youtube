'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { postJson } from './post-button';

/** Start a topic search from seed themes, or from a topic you type. */
export function TopicSearchForm({ seedThemes }: { seedThemes: string[] }) {
  const router = useRouter();
  const [mode, setMode] = useState<'themes' | 'topic'>('themes');
  const [themes, setThemes] = useState<string[]>(seedThemes.slice(0, 2));
  const [topic, setTopic] = useState('');
  const [cap, setCap] = useState('10');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const request = mode === 'themes' ? { mode, themes } : { mode, topic: topic.trim() };
      const data = await postJson('/api/topics/search', { request, costCapUsd: Number(cap) });
      router.push(`/episodes/${String(data.episodeId)}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="panel form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="row">
        <label>
          <input type="radio" checked={mode === 'themes'} onChange={() => setMode('themes')} /> Seed
          themes
        </label>
        <label>
          <input type="radio" checked={mode === 'topic'} onChange={() => setMode('topic')} /> A
          topic I type
        </label>
      </div>
      {mode === 'themes' ? (
        <div className="themes">
          {seedThemes.map((t) => (
            <label key={t} className="theme">
              <input
                type="checkbox"
                checked={themes.includes(t)}
                onChange={(e) =>
                  setThemes(e.target.checked ? [...themes, t] : themes.filter((x) => x !== t))
                }
              />{' '}
              {t}
            </label>
          ))}
        </div>
      ) : (
        <input
          className="text"
          placeholder="e.g. Kodak and the digital camera, or a company name"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        />
      )}
      <div className="row">
        <label>
          Cost cap (USD){' '}
          <input
            className="num-input"
            type="number"
            min="1"
            step="1"
            value={cap}
            onChange={(e) => setCap(e.target.value)}
          />
        </label>
        <button
          className="btn btn-primary"
          type="submit"
          disabled={busy || (mode === 'themes' ? themes.length === 0 : topic.trim().length < 3)}
        >
          {busy ? 'Starting…' : 'Start topic search'}
        </button>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
    </form>
  );
}
