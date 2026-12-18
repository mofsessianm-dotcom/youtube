import { InvalidStorageKeyError, StorageNotFoundError, validateKey } from '@tbbe/storage';
import { services } from '../../../../lib/server';

export const dynamic = 'force-dynamic';

const TYPES: Record<string, string> = {
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
};

/** Serves stored stage outputs and source snapshots. Only keys under episodes/ are reachable. */
export async function GET(_request: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const { key: parts } = await params;
  const key = parts.map(decodeURIComponent).join('/');
  try {
    validateKey(key);
    if (!key.startsWith('episodes/')) return new Response('Not found', { status: 404 });
    const body = await services().storage.get(key);
    const ext = key.split('.').pop() ?? '';
    return new Response(new Uint8Array(body), {
      headers: {
        'content-type': TYPES[ext] ?? 'application/octet-stream',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (error) {
    if (error instanceof InvalidStorageKeyError) return new Response('Bad key', { status: 400 });
    if (error instanceof StorageNotFoundError) return new Response('Not found', { status: 404 });
    throw error;
  }
}
