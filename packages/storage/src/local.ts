import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  InvalidStorageKeyError,
  type PutResult,
  type Storage,
  type StorageStat,
  StorageNotFoundError,
  validateKey,
  validatePrefix,
} from './storage';

const TEMP_MARK = '.tmp-';

/**
 * Files under a root folder (default `./data`, gitignored). Writes go to a temp file and are
 * renamed into place, so a crash mid-write never leaves a half-written output for a resumed
 * stage to read.
 */
export class LocalStorage implements Storage {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private pathFor(key: string): string {
    validateKey(key);
    const full = path.resolve(this.root, ...key.split('/'));
    if (!full.startsWith(this.root + path.sep)) {
      throw new InvalidStorageKeyError(key, 'resolves outside the storage root');
    }
    return full;
  }

  private tempFor(full: string): string {
    return `${full}${TEMP_MARK}${randomBytes(6).toString('hex')}`;
  }

  async put(key: string, data: Buffer | Uint8Array | string): Promise<PutResult> {
    const full = this.pathFor(key);
    const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
    await mkdir(path.dirname(full), { recursive: true });
    const temp = this.tempFor(full);
    try {
      await writeFile(temp, bytes, { flush: true });
      await rename(temp, full);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
    return {
      key,
      size: bytes.length,
      contentHash: createHash('sha256').update(bytes).digest('hex'),
    };
  }

  async putStream(key: string, stream: Readable): Promise<PutResult> {
    const full = this.pathFor(key);
    await mkdir(path.dirname(full), { recursive: true });
    const temp = this.tempFor(full);
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk);
        size += chunk.length;
        callback(null, chunk);
      },
    });
    try {
      await pipeline(stream, meter, createWriteStream(temp, { flush: true }));
      await rename(temp, full);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
    return { key, size, contentHash: hash.digest('hex') };
  }

  async get(key: string): Promise<Buffer> {
    try {
      return await readFile(this.pathFor(key));
    } catch (error) {
      if (isNotFound(error)) throw new StorageNotFoundError(key);
      throw error;
    }
  }

  async getStream(key: string): Promise<Readable> {
    const full = this.pathFor(key);
    if (!(await this.stat(key))) throw new StorageNotFoundError(key);
    return createReadStream(full);
  }

  async exists(key: string): Promise<boolean> {
    return (await this.stat(key)) !== null;
  }

  async stat(key: string): Promise<StorageStat | null> {
    try {
      const s = await stat(this.pathFor(key));
      return s.isFile() ? { size: s.size, modifiedAt: s.mtime } : null;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async list(prefix: string): Promise<string[]> {
    const clean = validatePrefix(prefix);
    const base = clean === '' ? this.root : this.pathFor(clean);
    const keys: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (isNotFound(error)) return;
        throw error;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile() && !entry.name.includes(TEMP_MARK)) {
          keys.push(path.relative(this.root, full).split(path.sep).join('/'));
        }
      }
    };
    await walk(base);
    return keys.sort();
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    ((error as { code: string }).code === 'ENOENT' ||
      (error as { code: string }).code === 'ENOTDIR')
  );
}
