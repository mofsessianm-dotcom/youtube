# TBBE Studio

Production system for **The Business Behind Everything**, a faceless YouTube channel of 10 to 12-minute business documentaries. It takes a topic to a finished, fact-checked video, with three human approval checkpoints, and never publishes without approval.

The full plan is in [docs/BUILD_BRIEF.md](docs/BUILD_BRIEF.md). Progress and decisions are in [docs/PROGRESS.md](docs/PROGRESS.md).

## Status

| Milestone | What it adds | Status |
| --- | --- | --- |
| 0. Foundations | Pipeline engine, job queue, retries, resume after crash, cost ledger, spend cap, dashboard | Done |
| 1. Research and script | Topic scoring, research with sources, fact-checked script, approval screens | Next |
| 2 to 5 | Voice, visuals, rendering, packaging, Shorts, quality checks, upload | Planned |

## Quick start

You need Docker Desktop, Node 22+ and pnpm.

```bash
pnpm install
cp .env.example .env          # mock providers by default: no paid calls
docker compose up -d          # Postgres and Redis on 127.0.0.1
pnpm db:migrate
pnpm dev                      # dashboard on http://127.0.0.1:3000, worker alongside
```

Try the milestone 0 demo: open the dashboard and press **Start demo run**, or run `pnpm demo:m0`. Stage B fails once and retries. While stage C is running, stop the worker (Ctrl+C in its terminal, or kill it) and start it again: only C runs again.

The job queue viewer is at http://127.0.0.1:3000/admin/queues.

## Commands

| Command | Does |
| --- | --- |
| `pnpm dev` | Dashboard and worker with reload |
| `pnpm test` | Unit tests (no services needed) |
| `pnpm test:integration` | Engine and milestone 0 gate tests (needs `docker compose up -d`) |
| `pnpm test:gate:m0` | Just the milestone 0 gate test |
| `pnpm typecheck` | TypeScript across every package |
| `pnpm db:generate` | New SQL migration after changing `packages/db/src/schema.ts` |
| `pnpm db:migrate` | Apply migrations (the worker also does this on start) |
| `pnpm demo:m0` | Start a demo episode (`--sleep 15 --cap 10 --no-fail`) |

Integration tests use a separate `tbbe_test` database and Redis db 15, so they never touch your dev data.

## Layout

```
apps/web            Next.js dashboard (binds to 127.0.0.1 only)
apps/worker         BullMQ worker running the pipeline engine, plus Bull Board
packages/core       engine, stage registry, budget guard, config, env, queue
packages/db         Drizzle schema and SQL migrations (Postgres)
packages/providers  Claude, YouTube Data API and SEC EDGAR adapters, each with a mock
packages/stages     stage implementations
packages/storage    file storage for stage outputs, sources and media
config/             prices, models, scoring weights, source tiers
brand/              brand kit used by every stage
```

## Safety rails

- `PROVIDERS=mock` is the default; tests never call paid APIs.
- Every paid call goes through the episode's spend cap and is logged in the cost ledger.
- API keys live only in `.env` (gitignored) and are redacted from logs.
- Nothing is published without an explicit approval in the dashboard.
