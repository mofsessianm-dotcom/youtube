import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat, writeFile, rename } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

export interface StoredObject {
  key: string;
  size: number;
  sha256: string;
}

/**
 * Object storage used for stage inputs/outputs, source snapshots and media.
 * LocalStorage is used now; an S3-compatible implementation will share this interface.
 */
export interface Storage {
  put(key: string, data: Buffer | string): Promise<StoredObject>;
  putJson(key: string, value: unknown): Promise<StoredObject>;
  get(key: string): Promise<Buffer>;
  getText(key: string): Promise<string>;
  getJson<T = unknown>(key: string): Promise<T>;
  exists(key: string): Promise<boolean>;
  list(prefix: string): Promise<string[]>;
  delete(key: string): Promise<void>;
}

export class InvalidStorageKeyError extends Error {
  override name = "InvalidStorageKeyError";
}

const KEY_PATTERN = /^[A-Za-z0-9._\-/]+$/;

export function assertValidKey(key: string): void {
  if (
    key.length === 0 ||
    key.length > 512 ||
    !KEY_PATTERN.test(key) ||
    key.startsWith("/") ||
    key.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new InvalidStorageKeyError(`Invalid storage key: ${JSON.stringify(key)}`);
  }
}

export class LocalStorage implements Storage {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private pathFor(key: string): string {
    assertValidKey(key);
    const full = resolve(this.root, key);
    if (full !== this.root && !full.startsWith(this.root + sep)) {
      throw new InvalidStorageKeyError(`Key escapes storage root: ${key}`);
    }
    return full;
  }

  async put(key: string, data: Buffer | string): Promise<StoredObject> {
    const path = this.pathFor(key);
    const buffer = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    await mkdir(dirname(path), { recursive: true });
    // Write to a temp file then rename, so a crash never leaves a half-written object.
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, buffer);
    await rename(tmp, path);
    return { key, size: buffer.length, sha256: createHash("sha256").update(buffer).digest("hex") };
  }

  putJson(key: string, value: unknown): Promise<StoredObject> {
    return this.put(key, JSON.stringify(value, null, 2));
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.pathFor(key));
  }

  async getText(key: string): Promise<string> {
    return (await this.get(key)).toString("utf8");
  }

  async getJson<T = unknown>(key: string): Promise<T> {
    return JSON.parse(await this.getText(key)) as T;
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.pathFor(key));
      return true;
    } catch {
      return false;
    }
  }

  async list(prefix: string): Promise<string[]> {
    const base = prefix === "" ? this.root : this.pathFor(prefix.replace(/\/$/, ""));
    const results: string[] = [];
    const walk = async (dir: string) => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (!entry.name.endsWith(".tmp")) results.push(relative(this.root, full).split(sep).join("/"));
      }
    };
    await walk(base);
    return results.sort();
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }
}
