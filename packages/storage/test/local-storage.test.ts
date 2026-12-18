import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InvalidStorageKeyError, LocalStorage } from "../src/index";

describe("LocalStorage", () => {
  let root: string;
  let storage: LocalStorage;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "tbbe-storage-"));
    storage = new LocalStorage(root);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("round-trips text and JSON and reports a checksum", async () => {
    const stored = await storage.putJson("episodes/e1/out.json", { a: 1 });
    expect(stored.size).toBeGreaterThan(0);
    expect(stored.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(await storage.getJson("episodes/e1/out.json")).toEqual({ a: 1 });
    expect(await storage.exists("episodes/e1/out.json")).toBe(true);
    expect(await storage.exists("episodes/e1/missing.json")).toBe(false);
  });

  it("lists keys under a prefix", async () => {
    await storage.put("episodes/e1/a.txt", "a");
    await storage.put("episodes/e1/sub/b.txt", "b");
    await storage.put("episodes/e2/c.txt", "c");
    expect(await storage.list("episodes/e1")).toEqual(["episodes/e1/a.txt", "episodes/e1/sub/b.txt"]);
  });

  it("rejects keys that could escape the storage root", async () => {
    for (const bad of ["../etc/passwd", "/abs/path", "a/../../b", "a//b", "a/./b", "with space"]) {
      await expect(storage.put(bad, "x")).rejects.toBeInstanceOf(InvalidStorageKeyError);
    }
  });

  it("deletes objects", async () => {
    await storage.put("x/y.txt", "y");
    await storage.delete("x/y.txt");
    expect(await storage.exists("x/y.txt")).toBe(false);
  });
});
