# Progress log

## 2026-12-18: milestone 0 built, gate passing (awaiting Taro's sign-off)

### What was built

- **Monorepo:** pnpm workspaces, strict TypeScript, ESLint (with type-aware and Next rules), Prettier, vitest projects (`unit`, `integration`, `gate-engine`, `gate-web`). `docker-compose.yml` runs Postgres 16 and Redis 7 bound to 127.0.0.1. There is a zod env schema and `pnpm run doctor`.
- **`packages/db`:** every table from the brief (Asset included) on Prisma 7.10.1, plus the initial migration and an idempotent seed. `EpisodeStatus` is generated from the stage registry (`pnpm db:gen-status`), and a test fails if it drifts.
- **`packages/storage`:** the `Storage` interface and `LocalStorage` (atomic writes, traversal-safe keys, sha256). Keys follow plan §3.2.
- **`packages/core`:**
  - the stage contract and registry, holding all 20 reserved stages, the 3 gates and the selftest stages
  - the pipeline engine (idempotency keys, reuse, gates, retries, resume)
  - the budget guard and cost ledger, pricing and brand-kit configs, and the pino logger with redaction
  - a JSON-in/JSON-out subprocess helper for the later Python and FFmpeg tools
- **`packages/providers`:**
  - deterministic mocks for the LLM, YouTube and EDGAR, plus live stubs that fail fast until milestone 1
  - a record/replay fixture store: a missing fixture is an error, never a live call
- **`apps/worker`:** the BullMQ worker with retries and backoff, the startup reconciler (crash resume), graceful shutdown, `pnpm demo:m0` and `pnpm demo:kill-worker`.
- **`apps/web`:**
  - `/episodes`, `/episodes/[id]` and `/admin/queues` (Bull Board), served by one custom server on 127.0.0.1
  - `/api/storage/...` serves stored outputs, only under `episodes/`

### How the engine works (short version)

- **Walking the pipeline:** `advance()` walks the pipeline from the first stage and computes each stage's key: `hash(episodeId, stage, version, inputHash)`.
  - A stage with a succeeded run for that key is reused, and a reuse row is recorded.
  - A gate stops the walk until someone decides it.
  - The first stage that still has to run gets one queued run and one BullMQ job; the job id is the key.
  - The same call starts an episode, continues it after each stage, resumes it after a crash or a budget pause, and will re-run only what changed after a gate send-back in later milestones.
- **Crash recovery:** a killed worker's job returns to the queue when its lock expires (30 s in production, 2 s in tests). On start the worker re-walks every mid-stage episode. The orphaned attempt is marked "Interrupted", and only that stage runs again. A crash doesn't use up one of the 3 retries.
- **Budget guard:** every paid call goes through budget-wrapped providers in the stage context. `charge` locks the episode row and checks spent + in-flight holds + the call's worst-case estimate against the cap before anything is spent.

### Gate result

`pnpm test:gate` passes all 10 checks. The engine part covers brief points 1–4 with a worker that is really SIGKILLed mid-C. The dashboard part covers point 5 against the real built server. The engine part passed three extra repeat runs. Unit tests (96) and integration tests (9) pass too. All of this ran in a cloud container against native Postgres 16 and Redis 7 (no Docker daemon there). **The first `docker compose up` is on Taro's machine.**

### Decisions (approved in the M0 plan unless marked)

- TypeScript **6.0**, not 7.x: typescript-eslint and eslint-config-next don't support 7 yet.
- Prisma **7.10.1** pinned for both CLI and client: the `prisma` CLI's npm `latest` tag pointed at an 8.0 release candidate. Prisma 7 needs the `pg` driver adapter and `prisma.config.ts`, and doesn't load `.env` itself; the config loads the repo-root `.env`.
- Node **22.12+**, which Prisma 7 and vitest 5 require.
- Bull Board is mounted in the web app's custom server (Express), not the worker, so the queue view survives a worker kill.
- The dummy stages are a permanent `selftest` pipeline (`selftest.a`/`.b`/`.c`), usable as an engine health check.
- Schema additions to the brief, all additive:
  - `Episode.pipeline`, `Episode.params` (first-stage input) and `Episode.updatedAt`
  - `StageRun.inputHash` and `StageRun.reusedFromId`
  - `StageRun` status `awaiting_approval`
  - `Claim.key` (the "c3" id inside the script)
  - `Approval.stageRunId` (ties an approval to the gate's exact input)
  - a `BudgetHold` table
  - statuses `created`, `completed` and `canceled`
  - a CHECK constraint keeping `Source.tier` between 1 and 3

  `Episode.params`, `Claim.key`, `Approval.stageRunId` and the `awaiting_approval` status were not listed in the plan.
- StageRun is one row per execution attempt. Reuse is recorded as an extra row (`attempt 0`, `reusedFromId` set) so the dashboard can show it.
- One paid LLM call writes one CostEntry per unit (input tokens, output tokens, later web searches). The selftest call therefore writes two rows totalling $0.0054.
- Money is Postgres `Decimal`. The budget estimate is deliberately high: about 3 characters per token for the prompt, full `max_tokens` of output, every allowed web search, plus allowances for search and fetch result tokens (`ESTIMATE_ALLOWANCES`, to calibrate in M1).
- `pricing.json` refuses to guess: an unknown model, or cache tokens without a configured cache rate, fail with `PricingError`.
- Test suites use their own database (`tbbe_test`), Redis db 15 and storage directory. The reset refuses any database not ending in `_test`, and Redis db 0.
- Use `pnpm run doctor`, not `pnpm doctor`: pnpm has a built-in `doctor` command that shadows the script.
- `docker-compose.yml` creates `tbbe_test` with an init script. It only runs when the Postgres volume is first created.
- Gate send-back ("request changes") throws "arrives in milestone 1": routing to `script.revise` is M1 work. Approve and reject work.

### Open questions

- **Haiku 5.5 above 100K prompt tokens:** the brief gives no rate. `pricing.json` uses $0.50/$2.50 per MTok from the Claude API reference; re-check at the pricing page in M1.
- **Cache pricing:** left out until prompt caching is used (M1). Add `cacheReadPerMTok` and `cacheWritePerMTok` from the pricing page then.
- **YouTube quota costs:** the mock follows the brief (search has its own 100-call bucket; list calls cost 1 unit). Verify against current YouTube Data API docs before the live adapter (M1).
- **G3, cost cap vs the $11–15 estimate:** unchanged. It matters from M2, and the cap is per episode.
- No build-plan [GUESS] item was resolved in M0: they all concern M2 and later.

### Not done in M0 (by design)

Live provider adapters (M1), changes-requested routing (M1), a dashboard button to resume a paused episode (for now `engine.setCostCap` plus `engine.resume`; M1 adds UI with the gate pages), Python, Remotion, FFmpeg.

## 2026-12-18: repo set up

- Added the build brief, the full build plan, README and CLAUDE.md. No code yet.
- Decided: visual style is data visuals and document cards first, free stock and public-domain archive as support, AI images off by default (plan G1).
- Open: per-episode cost cap ($10 default, estimate $11 to $15 with narration, plan G3); remaining guesses G2 to G10 in plan section 9.

## Notes

- No dashboard auth in milestones 0 and 1. **Auth is required before any remote hosting.** The dashboard binds to 127.0.0.1, and the env schema refuses any non-loopback `WEB_HOST`.
