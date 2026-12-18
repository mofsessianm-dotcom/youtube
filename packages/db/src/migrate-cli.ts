import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createDb } from "./client";
import { runMigrations } from "./migrate";

function loadRootEnv() {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, ".env");
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) {
      if (existsSync(candidate)) process.loadEnvFile(candidate);
      return;
    }
    dir = dirname(dir);
  }
}

loadRootEnv();
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env first.");
  process.exit(1);
}

const { db, close } = createDb(url, { max: 1 });
try {
  await runMigrations(db);
  console.log("Database migrations applied.");
} finally {
  await close();
}
