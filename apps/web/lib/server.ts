import { createDefaultRegistry, loadEnv, resolveFromRoot, type StageRegistry } from '@tbbe/core';
import { createDb, type Db } from '@tbbe/db';
import { LocalStorage } from '@tbbe/storage';

/** Process-wide singletons, cached on globalThis so dev hot reloads don't leak connections. */
const cache = globalThis as unknown as {
  __tbbe?: { db: Db; storage: LocalStorage; registry: StageRegistry };
};

export function services() {
  if (!cache.__tbbe) {
    const env = loadEnv();
    cache.__tbbe = {
      db: createDb(env.DATABASE_URL, { max: 5 }),
      storage: new LocalStorage(resolveFromRoot(env.DATA_DIR)),
      registry: createDefaultRegistry(),
    };
  }
  return cache.__tbbe;
}
