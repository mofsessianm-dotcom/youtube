# Progress log

## 2026-12-18: milestone 1 built; automated gate passes; live episode next (Taro)

Branch `claude/m1-research-script` (from `claude/m0-foundation`), one commit per task.

### What was built

- **Config** (zod-validated, part of `EngineConfig`, so a change re-keys only the stages that read it):
  - `config/scoring.json`: the brief's weights, seed themes, 25 candidates, shortlist of 5, demand/gap/sourceability parameters
  - `config/sources.json`: tiers by domain, never-cite list (Wikipedia), targets of 8 sources and 3 tier 1, and fetch limits
  - `config/models.json`: model, effort, max tokens and tool limits per call purpose
  - `config/writing.json`: 1,500–1,800 words, 150 wpm, 30 s cold open, a reveal every 90 s, banned phrases
  - `config/pricing.json`: rewritten from the pricing page, with cache rates, the fallback models and the YouTube quota
- **Migration 2** (additive only): candidate ticker/CIK/reject reason, run ids on sources and script versions, `parentVersionId`, claim `checkKey`/`suggestedCorrection`/`checkedAt`, `Episode.approvedScriptVersionId`.
- **Engine:** gate decisions take a payload (the topic pick) and `changes_requested` with notes re-walks the pipeline; a gate's `decide`/`onDecision` hooks; every LLM attempt priced at its own model's rates (fallbacks included); `RefusalError` and `QuotaExhaustedError` are non-retryable.
- **Live providers:**
  - Anthropic: always streamed, with server tools, strict client tools, structured output, effort, server-side refusal fallbacks, `pause_turn` continuation and record/replay fixtures
  - YouTube Data API, with a daily quota check across all episodes
  - SEC EDGAR, with the User-Agent and a token bucket at 8 requests per second
  - Unit tests use documented response shapes only; a global test guard blocks any non-loopback request.
- **Stages:**
  - `topic.discover`: 25 candidates; repeats of past episodes are rejected with a reason
  - `topic.score`: demand from YouTube outlier ratios, gap, sourceability (EDGAR, or a quick web search for the top 12), and story/evergreen rubrics
  - `gate.topic`: picking a candidate renames the episode
  - `research.plan`: 10–15 questions across the six beats
  - `research.collect`:
    - EDGAR facts snapshot and 10-K Items 1A and 7 for public companies
    - web search, then fetch, then verbatim extraction for the rest
    - tiering, and a check against the source targets
  - `script.draft`: Opus 5.5, one repair attempt on invalid output
  - `script.factcheck`: deterministic pre-checks, then one fresh-context Sonnet call per claim; verdicts are reused by `checkKey`
  - `script.revise`: up to 2 rounds of fixing or cutting, plus your notes
  - `script.lint`
  - `gate.script`: approval needs a passing lint
- **Dashboard:**
  - `/topics`: start a search, see each shortlist with scores and evidence, pick a topic
  - `/episodes/[id]/script`:
    - claims highlighted by verdict; clicking one shows its excerpts and snapshot links
    - inline editing that saves a new human version
    - the lint report, and approve / request changes / reject
  - `/episodes/[id]/research`: sources by tier, with excerpts and the claims citing them
  - episode page: cost per stage, Claude spend against the $8 target, and resume with a raised cap
  - Every POST checks Host, same-origin Origin and a JSON body.
- **`pnpm live:smoke`:** one tiny call each to Claude (Haiku), YouTube (1 unit) and EDGAR, through the budget guard, recorded on a `live-smoke-*` episode.

### Gate result

**Automated part, gate point 1, mock mode:** `pnpm test:gate` passes all 23 checks: 12 engine and 11 dashboard, M0's included.

- **Engine gate:**
  - seed themes give 25 candidates; the repeat of a seeded past episode is rejected; 5 are shortlisted with evidence
  - the pick records an Approval
  - research finds at least 8 sources, at least 3 of them tier 1 (the company is public), with every excerpt verbatim in its snapshot
  - the draft's planted unsupported claim is contradicted, and revise cuts it
  - the script reaches `awaiting_script_approval` and passes lint, with every claim supported
  - every paid stage has cost entries
- **Dashboard gate:**
  - `/topics` shows the five candidates
  - the research page shows sources by tier, and its snapshot links work
  - the script page shows the verdicts, lint and decision buttons
  - stale edits, cross-site POSTs and change requests without notes are refused
  - approving there completes the episode, and its page shows cost per stage and Claude spend

Also passing: 169 unit tests, 26 integration tests, lint, typecheck and Prettier. I also ran the whole flow in a browser against the dev server: search, pick, edit, request changes, then approve, with no page errors. Mock costs are not a forecast.

**Live part, gate points 2 and 3, not run yet:** this needs your keys; the steps are below.

### Running the live episode (Taro)

1. In `.env`, set:
   - `PROVIDERS=live`
   - `ANTHROPIC_API_KEY` and `YOUTUBE_API_KEY`
   - `SEC_USER_AGENT`: a name and an email, which SEC requires, e.g. `TBBE Research you@yourdomain.com`
2. `docker compose up -d`, `pnpm db:migrate`, `pnpm run doctor`.
3. `pnpm live:smoke`: three ✓ lines, well under $0.001 and 1 YouTube unit.
4. `pnpm dev:worker` and `pnpm dev:web`, then open http://127.0.0.1:3000/topics.
5. Start a search, then pick a topic. Research and the draft run by themselves. When the episode page says the script is ready, review it on the script page, edit or request changes if needed, and approve.
6. If the episode pauses at the $10 cap or a stage fails, use Resume on the episode page. Finished stages are reused.
7. Send me the episode id: I'll read the ledger and the logs with you, and calibrate the estimates.

**Quota:** a topic search uses about 24 of YouTube's 100 daily `search.list` calls (one per candidate), so about 4 searches a day. It uses a few hundred of the 10,000 daily units.

### Verified facts (checked 2026-12-18 in official docs)

- **Claude prices (pricing page):**
  - Opus 5.5 $4/$20, Sonnet 5.5 $2/$10
  - Haiku 5.5 $0.10/$0.50, and $0.50/$2.50 for prompts over 100K tokens (this answers M0's open question)
  - fallback models: Opus 5 and Opus 4.8 at $5/$25, Sonnet 5 at $2/$10
  - cache rates for all of these (this answers M0's other open question)
  - web search $10 per 1,000
- **Claude API:**
  - Tool types are `web_search_20260318` and `web_fetch_20260318`.
  - Structured output can't be combined with citations, and web search always cites. So searching calls return their findings through strict client tools, and extraction is a separate call.
  - Server-side fallbacks use `fallbacks: "default"` with beta `server-side-fallback-2026-07-01`, for Opus 5.5 and Sonnet 5.5 only (Haiku 5.5 has none). Each attempt is billed per entry in `usage.iterations`.
  - Haiku 5.5 accepts `effort` (`low`–`max`, default `medium`) and thinks by default; thinking counts toward `max_tokens`.
  - Opus 5.5 and Sonnet 5.5 reject forced `tool_choice` and non-default `temperature`. The provider sends neither.
- **YouTube Data API (developers.google.com):**
  - `search.list` has its own daily bucket of 100 calls, at 1 per call.
  - `videos.list`, `channels.list` and `playlistItems.list` cost 1 unit each from the 10,000-unit pool, and each extra page costs again.
  - Quotas reset at midnight Pacific time.
- **SEC EDGAR (sec.gov):**
  - endpoints `data.sec.gov/submissions/CIK##########.json` and `/api/xbrl/companyfacts/CIK##########.json` (10-digit, zero-padded CIK)
  - `www.sec.gov/files/company_tickers.json` for the ticker list
  - filings at `/Archives/edgar/data/<cik>/<accession without dashes>/<document>`
  - at most 10 requests per second, and a User-Agent with a name and an email is required

### Decisions (approved in the M1 plan unless marked)

- A topic search runs inside an episode created up front, and the pick turns it into that episode. The main pipeline ends at `gate.script`, where approval sets `completed`. The reserved stages stay registered.
- **Not in the plan:** there is no separate `WebFetcher` provider. `research.collect` fetches web pages with the Haiku `web_fetch` call through the LLM provider (purpose `research.fetch`), and SEC archive URLs through `edgar.getFilingText`. The behaviour is the same, with one interface fewer.
- Claim verdicts keep the brief's names: `supported`, `partial`, `contradicted`, `insufficient` (plus `unverified`). An allegation needs 2 sources from different publishers, one of them tier 1 or 2. Tier 3 never supports a number, date or allegation.
- Edits and send-backs reuse the M0 key-driven walk. Saving an edit re-runs the fact-check only for changed claims (unchanged ones reuse their verdict by `checkKey`), then lint. A send-back re-runs revise only.
- **Not in the plan:**
  - Picking a topic renames the slug to `<company-angle>-<last 6 of the episode id>`.
  - Claude spend counts ledger entries whose model starts with `claude`, fallback models included. The $8 target is a constant in `apps/web/lib/format.ts`, not config.
  - `live:smoke` records on an episode row with `pipeline: smoke` and no stages, charging with no stage run (`BudgetScope.stageRunId` may now be null).
  - `research.fetch` gets 4,000 max tokens, not 1,000, to leave Haiku room to think.
- **Test infrastructure (not in the plan):**
  - Integration files that depend on past topics empty the test database first.
  - The gate storage folder is emptied once per run, and the dashboard is built once, so gate files can run in any order (they do: M1 ran before M0).
  - The dashboard gate approves the M1 episode, so `pnpm test:gate:web` on its own needs `pnpm test:gate`.
- Claude CLI provider: deferred until after the M1 gate, as you approved.
- **Network:** this cloud session uses a personal environment named "youtube" that allows `developers.google.com`, `www.sec.gov` and `data.sec.gov`. I used them only to read documentation; no API was called. Its setup script (`pnpm install --frozen-lockfile`) only runs in a fresh session and hasn't been tried yet.

### Open questions

- **Calibration:** the budget estimates stay deliberately high until the first live ledger. After the live run, compare holds with actual costs per stage and tune `ESTIMATE_ALLOWANCES`. The cost table in the M1 plan (~$3–5 a script) is still an estimate.
- **Live research yield:** a private company might fall short of 8 sources. `research.collect` then fails and shows the counts: resume to try again, or pick another topic.
- **Script length:** lint enforces 1,500–1,800 words, but revise doesn't fix length on its own. If a live draft misses, request changes with a note ("cut about 150 words from the consequences").
- **Refusal fallbacks** are tested only against documented response shapes until a live refusal happens.
- **G3 (cost cap vs the $11–15 estimate):** unchanged. It matters from M2.
- **One unexplained test failure:** in about 12 full integration runs, the script test's setup failed once, and I didn't capture its output. It then passed 11 times in a row. `waitForStatus` now fails at once with the failed stage's error instead of timing out, so if it happens again the output will say why.

## 2026-12-18: milestone 0 built; gate passed and signed off by Taro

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

Live provider adapters (M1), changes-requested routing (M1), a dashboard button to resume a paused episode (for now `engine.setCostCap` plus `engine.resume`; M1 adds UI with the gate pages), Python, Remotion, FFmpeg. All three M1 items are now built.

## 2026-12-18: repo set up

- Added the build brief, the full build plan, README and CLAUDE.md. No code yet.
- Decided: visual style is data visuals and document cards first, free stock and public-domain archive as support, AI images off by default (plan G1).
- Open: per-episode cost cap ($10 default, estimate $11 to $15 with narration, plan G3); remaining guesses G2 to G10 in plan section 9.

## Notes

- No dashboard auth in milestones 0 and 1. **Auth is required before any remote hosting.** The dashboard binds to 127.0.0.1, and the env schema refuses any non-loopback `WEB_HOST`.
