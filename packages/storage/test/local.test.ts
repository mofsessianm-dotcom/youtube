import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  getJson,
  InvalidStorageKeyError,
  LocalStorage,
  putJson,
  storageKeys,
  StorageNotFoundError,
} from '../src/index';

let root: string;
let storage: LocalStorage;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tbbe-storage-'));
  storage = new LocalStorage(root);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('LocalStorage', () => {
  it('round-trips bytes and returns size and sha256', async () => {
    const result = await storage.put('episodes/e1/selftest.a/r1/output.json', '{"ok":true}');
    expect(result).toEqual({
      key: 'episodes/e1/selftest.a/r1/output.json',
      size: 11,
      contentHash: sha('{"ok":true}'),
    });
    expect((await storage.get(result.key)).toString()).toBe('{"ok":true}');
    expect(await storage.exists(result.key)).toBe(true);
    expect((await storage.stat(result.key))?.size).toBe(11);
  });

  it('overwrites atomically and leaves no temp files behind', async () => {
    await storage.put('a/b.txt', 'one');
    await storage.put('a/b.txt', 'two');
    expect((await storage.get('a/b.txt')).toString()).toBe('two');
    expect(await readdir(path.join(root, 'a'))).toEqual(['b.txt']);
  });

  it('streams in and out with the same hash', async () => {
    const body = 'x'.repeat(100_000);
    const result = await storage.putStream(
      'big/file.bin',
      Readable.from([body.slice(0, 5), body.slice(5)]),
    );
    expect(result.size).toBe(100_000);
    expect(result.contentHash).toBe(sha(body));
    const chunks: Buffer[] = [];
    for await (const chunk of await storage.getStream('big/file.bin')) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe(body);
  });

  it('lists keys under a prefix, sorted, and ignores missing prefixes', async () => {
    await storage.put('episodes/e1/x/2.txt', '2');
    await storage.put('episodes/e1/x/1.txt', '1');
    await storage.put('episodes/e2/y.txt', 'y');
    expect(await storage.list('episodes/e1')).toEqual([
      'episodes/e1/x/1.txt',
      'episodes/e1/x/2.txt',
    ]);
    expect(await storage.list('episodes/e1/')).toHaveLength(2);
    expect(await storage.list('episodes/none')).toEqual([]);
    expect(await storage.list('')).toHaveLength(3);
  });

  it('throws StorageNotFoundError for missing keys and deletes idempotently', async () => {
    await expect(storage.get('nope.txt')).rejects.toBeInstanceOf(StorageNotFoundError);
    await expect(storage.getStream('nope.txt')).rejects.toBeInstanceOf(StorageNotFoundError);
    expect(await storage.stat('nope.txt')).toBeNull();
    await storage.put('d.txt', 'd');
    await storage.delete('d.txt');
    await storage.delete('d.txt');
    expect(await storage.exists('d.txt')).toBe(false);
  });

  it.each(['../escape.txt', '/etc/passwd', 'a//b', 'a/../b', 'a\\b', '.hidden', 'a/./b', ''])(
    'rejects unsafe key %j',
    async (key) => {
      await expect(storage.put(key, 'x')).rejects.toBeInstanceOf(InvalidStorageKeyError);
    },
  );

  it('validates JSON on the way out', async () => {
    await putJson(storage, 'j.json', { n: 1 });
    expect(await getJson(storage, 'j.json', z.object({ n: z.number() }))).toEqual({ n: 1 });
    await expect(getJson(storage, 'j.json', z.object({ n: z.string() }))).rejects.toThrow();
  });

  it('builds keys with the documented layout', () => {
    expect(storageKeys.stageRunFile('e1', 'script.draft', 'r1', 'output.json')).toBe(
      'episodes/e1/script.draft/r1/output.json',
    );
    expect(storageKeys.sourceSnapshot('e1', 's1')).toBe('episodes/e1/sources/s1.txt');
    expect(() => storageKeys.asset('e1', '../x', 'png')).toThrow(InvalidStorageKeyError);
  });
});
