import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Database } from "./client";

// Kept out of the package index (import from "@tbbe/db/migrate") so the web bundle never includes it.
export const migrationsFolder = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

export async function runMigrations(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder });
}
