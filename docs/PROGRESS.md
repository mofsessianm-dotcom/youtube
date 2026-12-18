# Progress

## Milestone 0: foundations (done, 18 December 2026)

### Built

- **Monorepo** (pnpm workspaces, TypeScript strict): `apps/web`, `apps/worker`, `packages/{core,db,providers,stages,storage}`.
- **Pipeline engine** (`packages/core/src/engine.ts`):
  - Stage registry with every reserved stage name.
  - Stage runs keyed by episode + stage + version + input hash; finished keys are reused, never re-run.
  - Up to 3 attempts with exponential backoff for retryable errors only.
  - Resume after a crash through BullMQ stalled-job recovery.
  - Gates that stop at `awaiting_<gate>_approval`, then approve / request changes / reject.
  - Resume and re-run controls.
- **Budget guard and cost ledger** (`packages/core/src/budget.ts`): the cap check locks the episode row; a pause sets `paused_budget`.
- **Database** (`packages/db`): every table in the brief, including `assets` for later milestones, with SQL migrations.
- **Providers** (`packages/providers`): Anthropic (web search and web fetch tools from `config/providers.json`), an experimental Claude Code CLI adapter, YouTube Data API, SEC EDGAR (declared User-Agent, rate-limited under 10/s), and mocks for all of them.
- **Dashboard** (`apps/web`):
  - `/episodes` (status, current stage, spend vs cap; demo run form).
  - `/episodes/[id]` (stage timeline, runs with attempts and errors, outputs, costs, approvals; resume and re-run).
  - `/admin/queues` (Bull Board, proxied from the worker).
  - Binds to 127.0.0.1.
- **Config** validated with zod: `config/pricing.json`, `providers.json`, `scoring.json`, `sources.json`, `brand/brand-kit.json`.

### Gate result

`pnpm test:gate:m0` passes (5 tests, about 12 seconds; three consecutive runs passed):

1. A → B → C runs; B fails on its first attempt and succeeds on retry (B attempt = 2).
2. The worker is killed with SIGKILL while C runs. After restart only C re-runs (A attempt = 1, B = 2, C = 2), and the episode completes.
3. C's pretend paid call is in the cost ledger, linked to its run.
4. Re-running the finished episode reuses all three stages (attempt counts unchanged, no new costs).
5. An episode with a $0.01 cap pauses at C with `paused_budget` and spends nothing.
6. Starting a pipeline whose stages aren't built fails cleanly with a message.

`tests/engine-gates.test.ts` also covers the approval checkpoints: approve, request changes, reject, approval for the wrong gate, and resume while waiting.

### Decisions

- **Drizzle instead of Prisma.** Prisma 6 and 7 both download native engine binaries at install and generate time, which fails in restricted networks and CI sandboxes. Drizzle is pure TypeScript with plain SQL migrations, and the Postgres schema is the same as the brief.
- **Unknown errors fail fast.** Only known transient failures (429, 5xx, timeouts, network) are retried, so a bug never burns paid calls three times.
- **The web app never runs stage code.** It sends control jobs (start, resume, re-run, approve) to the worker, keeping the dashboard light.
- **Budget guard checks, it doesn't reserve.** Two parallel paid calls in the same episode could both pass a check near the cap. That's acceptable with one worker and sequential stages; revisit if stages run calls in parallel.
- **Bull Board lives in the worker** (port 3001) and the dashboard proxies `/admin/queues` to it.

### Open questions

- Pick the narrator voice (ElevenLabs) before milestone 2; record its id in `brand/brand-kit.json`.
- The dashboard has no login. It must get one before it's hosted anywhere but your own computer.

## Milestone 1: research and script (next)

See docs/BUILD_BRIEF.md. The engine, gates, `callLlm`/`callLlmJson`, providers and the `documentary` pipeline definition are already in place; milestone 1 adds the stages and the topic and script approval screens.
