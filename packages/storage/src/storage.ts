import type { Readable } from 'node:stream';
import type { z } from 'zod';

export interface PutResult {
  key: string;
  size: number;
  /** sha256 of the stored bytes, hex. */
  contentHash: string;
}

export interface StorageStat {
  size: number;
  modifiedAt: Date;
}

/**
 * Where stage outputs, source snapshots, assets and renders live. Everything is addressed by a
 * storage key (`episodes/<id>/...`), never by an absolute path, so S3Storage can replace
 * LocalStorage without touching callers.
 */
export interface Storage {
  put(key: string, data: Buffer | Uint8Array | string): Promise<PutResult>;
  putStream(key: string, stream: Readable): Promise<PutResult>;
  /** Throws StorageNotFoundError if the key doesn't exist. */
  get(key: string): Promise<Buffer>;
  /** Throws StorageNotFoundError if the key doesn't exist. */
  getStream(key: string): Promise<Readable>;
  exists(key: string): Promise<boolean>;
  stat(key: string): Promise<StorageStat | null>;
  /** Keys under a prefix, sorted. */
  list(prefix: string): Promise<string[]>;
  /** No-op if the key doesn't exist. */
  delete(key: string): Promise<void>;
}

export class InvalidStorageKeyError extends Error {
  override name = 'InvalidStorageKeyError';
  constructor(key: string, reason: string) {
    super(`Invalid storage key "${key}": ${reason}`);
  }
}

export class StorageNotFoundError extends Error {
  override name = 'StorageNotFoundError';
  constructor(readonly key: string) {
    super(`No stored object at "${key}"`);
  }
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Keys are relative, slash-separated, and every segment is a plain file name. */
export function validateKey(key: string): string {
  if (key.length === 0) throw new InvalidStorageKeyError(key, 'empty');
  if (key.length > 1024) throw new InvalidStorageKeyError(key, 'longer than 1024 characters');
  if (key.startsWith('/')) throw new InvalidStorageKeyError(key, 'must be relative');
  for (const segment of key.split('/')) {
    if (!SEGMENT.test(segment) || segment === '..' || segment.includes('..')) {
      throw new InvalidStorageKeyError(
        key,
        `segment "${segment}" must start with a letter or digit and use only letters, digits, ".", "_" and "-"`,
      );
    }
  }
  return key;
}

/** Validates a key prefix for list(); a trailing slash is allowed. */
export function validatePrefix(prefix: string): string {
  const trimmed = prefix.replace(/\/+$/, '');
  return trimmed === '' ? '' : validateKey(trimmed);
}

export async function putJson(storage: Storage, key: string, value: unknown): Promise<PutResult> {
  return storage.put(key, `${JSON.stringify(value, null, 2)}\n`);
}

export async function getJson<S extends z.ZodType>(
  storage: Storage,
  key: string,
  schema: S,
): Promise<z.infer<S>> {
  const raw = (await storage.get(key)).toString('utf8');
  return schema.parse(JSON.parse(raw));
}
