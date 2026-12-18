# Build brief: The Business Behind Everything, milestones 0 and 1

You are building the first two milestones of a production system for a faceless YouTube documentary channel called **The Business Behind Everything**. Each episode is a 10 to 12-minute documentary telling one company's story, built around the one decision the story turns on.

The full system will take a topic all the way to a finished, quality-checked video, with three human approval checkpoints. **This brief covers only milestones 0 and 1.** Every later milestone must slot in without reworking what you build now, so the architecture below is meant to last.

## How to work

1. Start in plan mode. Read this whole brief and propose an implementation plan for milestone 0. Wait for approval before writing code.
2. Build milestone 0, run its gate test (below), show me the result, then plan milestone 1 the same way.
3. Never call paid APIs in tests. Every provider has a mock, and `PROVIDERS=mock` is the default in development.
4. Ask before adding a dependency that isn't listed here.
5. Keep a `docs/PROGRESS.md` log: what was built, decisions made, open questions.
6. Look up current API details (Anthropic tool type strings, SDK versions) in the official docs. Don't guess them.

## Prerequisites (I will provide)

- Docker Desktop, Node 22+, pnpm.
- `ANTHROPIC_API_KEY`, needed only when `PROVIDERS=live`.
- `YOUTUBE_API_KEY`: a Google Cloud API key with YouTube Data API v3 enabled. Public data only, no OAuth at this stage.
- `SEC_USER_AGENT`: my name and email, e.g. `"TBBE research jane@example.com"`.

## Stack (fixed)

| Layer | Choice |
| --- | --- |
| Monorepo | pnpm workspaces, TypeScript everywhere, strict mode |
| Dashboard + API | Next.js (App Router) in `apps/web` |
| Jobs | BullMQ on Redis in `apps/worker`; Bull Board mounted at `/admin/queues` |
| Database | Postgres via Drizzle ORM in `packages/db` (changed from Prisma, which needs a native engine download; see docs/PROGRESS.md) |
| Validation | zod for every stage input/output, config file and env var |
| Storage | `Storage` interface in `packages/storage`; implement `LocalStorage` (root `./data`) now, `S3Storage` later with the same interface |
| Logging | pino structured logs with `episodeId`, `stage`, `runId`; secrets redacted |
| Tests | vitest; provider fixtures for record/replay |
| Local infra | `docker-compose.yml` with postgres and redis; app binds to 127.0.0.1 only |

Later milestones add Python helpers (narration, audio alignment) that the Node worker calls as subprocesses with JSON in and out, plus Remotion and FFmpeg for rendering. Leave room for them, but don't build them now.

## Repository layout

```
apps/web              Next.js dashboard + API routes
apps/worker           BullMQ workers and the pipeline orchestrator
packages/core         domain types, zod schemas, stage registry, pipeline engine, budget guard
packages/db           Drizzle schema, SQL migrations, client
packages/providers    llm/, youtube/, edgar/ adapters, each with a mock
packages/storage      Storage interface + LocalStorage
brand/brand-kit.json  colours, fonts, narrator voice id, chart and image style (zod-validated)
config/pricing.json   provider prices with source URL and date checked
config/scoring.json   topic scoring weights and thresholds
config/sources.json   source tier rules
data/                 local file storage (gitignored)
docs/PROGRESS.md
```

## Core architecture (milestone 0)

### Pipeline engine

- A **stage registry**: each stage declares `name`, `version`, input and output zod schemas, `isGate` (waits for human approval), `paid` (true if it may spend money), and `run(ctx)`.
- Reserve these stage names now, even though only the first group is built in these milestones:
  - **Built now:** `topic.discover`, `topic.score`, `gate.topic`, `research.plan`, `research.collect`, `script.draft`, `script.factcheck`, `script.revise`, `script.lint`, `gate.script`
  - **Reserved for later:** `scenes.plan`, `voice.generate`, `visuals.plan`, `visuals.generate`, `render.assemble`, `packaging.generate`, `shorts.cut`, `qa.run`, `gate.final`, `publish.upload`
- Each stage execution is a **StageRun** keyed by `hash(episodeId, stage, stageVersion, inputHash)`. If a succeeded run with the same key exists, reuse its output instead of running (and paying) again.
- The orchestrator enqueues the next stage when a stage succeeds. At a gate it stops and sets the episode status to `awaiting_<gate>_approval`.
- **Retries:** at most 3 attempts with exponential backoff, for retryable errors only (HTTP 429, 5xx, timeouts, network). Validation errors and contradicted facts fail fast with a clear message.
- **Resume:** if the worker dies mid-stage, restarting it re-runs only the unfinished stage.

### Budget guard and cost ledger

- Every paid provider call goes through `budget.charge(episodeId, estimate)` before it runs, and `budget.record(actual)` after.
- If spend plus the estimate would exceed the episode's `costCapUsd` (default $10), pause the run with status `paused_budget` and show it on the dashboard. Never spend silently past the cap.
- Compute actual costs from provider usage fields: input/output tokens, web search request counts, YouTube quota units (cost $0, but track units against the daily quota).
- Seed `config/pricing.json` with these values (checked December 2026 at platform.claude.com/docs/en/about-claude/pricing; store the URL and date in the file):
  - Claude Opus 5.5: $4 / $20 per million input/output tokens
  - Claude Sonnet 5.5: $2 / $10
  - Claude Haiku 5.5: $0.10 / $0.50 for prompts up to 100,000 tokens
  - Web search tool: $10 per 1,000 searches, plus tokens. Web fetch: tokens only.

### Data model (Drizzle)

Build these tables now. The asset fields exist so later milestones don't need a migration redesign.

- **Episode:** id, slug, workingTitle, company, status (enum covering every stage and gate), targetMinutes (default 11), costCapUsd, createdAt.
- **TopicCandidate:** id, company, angle, decisiveMoment, logline, demandScore, gapScore, sourceabilityScore, storyScore, evergreenScore, totalScore, evidence (JSON: competing videos with outlier ratios and links, filing counts), status (`candidate` / `shortlisted` / `picked` / `rejected`), episodeId?
- **Source:** id, episodeId, url, title, publisher, kind (`sec_filing`, `court_record`, `company_statement`, `official_data`, `trade_press`, `news`, `other`), tier (1–3), publishedAt, accessedAt, contentHash, snapshotPath (stored text copy).
- **Excerpt:** id, sourceId, text (verbatim quote), locator (section, page or paragraph).
- **ScriptVersion:** id, episodeId, version, author (`ai` / `human`), body (JSON, schema below), wordCount, estimatedSeconds, status.
- **Claim:** id, scriptVersionId, text, type (`number`, `date`, `name`, `allegation`, `quote`, `general`), requiredSources (1, or 2 for allegations), verdict (`unverified`, `supported`, `partial`, `contradicted`, `insufficient`), verifierNote.
- **ClaimExcerpt:** claimId, excerptId.
- **Approval:** id, episodeId, gate (`topic`, `script`, `final`), decision (`approved`, `changes_requested`, `rejected`), notes, decidedAt.
- **StageRun:** id, episodeId, stage, stageVersion, idempotencyKey, status (`queued`, `running`, `succeeded`, `failed`, `paused_budget`, `canceled`), attempt, inputRef, outputRef, error, startedAt, finishedAt.
- **CostEntry:** id, episodeId, stageRunId, provider, model, unit, quantity, usd, createdAt.
- **Asset** (later milestones): id, episodeId, kind, provider, path, contentHash, licence, attribution, sourceUrl, usd.

### Providers

Each capability is an interface with a live and a mock implementation, selected by config:

- `LlmProvider`: `complete(messages, opts)` and `completeJson(schema, messages, opts)`, with web search and web fetch enabled per call.
  - `AnthropicProvider` uses the Messages API and the current web search and web fetch server tools.
  - `ClaudeCliProvider` (optional, supervised runs only) shells out to the locally installed Claude Code in headless mode (`claude -p ... --output-format json`) on my own login.
  - Model per stage is set in config. Defaults: Opus 5.5 for `script.draft`, Sonnet 5.5 for research and fact-checking, Haiku 5.5 for classification.
- `YouTubeProvider`: search, video stats, channel uploads and stats. Track quota: search has its own default bucket of 100 calls a day; videos.list, channels.list and playlistItems.list cost 1 unit each from the 10,000-unit daily pool.
- `EdgarProvider`: ticker-to-CIK map, the company submissions JSON and XBRL company facts from data.sec.gov. Send `SEC_USER_AGENT` on every request and rate-limit to under 10 requests a second.

### Dashboard (milestone 0)

- `/episodes`: list with status, current stage and spend against the cap.
- `/episodes/[id]`: stage timeline, runs with attempts and errors, cost entries, links to stored outputs.
- `/admin/queues`: Bull Board.
- No auth in these milestones, so the app must bind to 127.0.0.1. Note in PROGRESS.md that auth is required before any remote hosting.

### Milestone 0 gate (must pass before milestone 1)

An automated test plus a manual demo:

1. Create a test episode that runs three dummy stages, A → B → C.
2. Stage B throws a retryable error on its first attempt, then succeeds on retry.
3. Kill the worker while C is running. On restart, only C re-runs; A and B are reused from their idempotency keys.
4. A dummy paid call records a CostEntry. A second episode with a $0.01 cap pauses with `paused_budget`.
5. The dashboard shows all of the above.

## Milestone 1: research and script

Goal: from seed themes to an approved, fully sourced 10 to 12-minute script.

### Stage `topic.discover`

- **Input:** seed themes from `config/scoring.json` (e.g. "companies that collapsed after one decision", "hidden monopolies in everyday products"), or a topic I type in the dashboard.
- **Work:** the LLM proposes 25 candidates, each with company, angle, decisive moment and a one-paragraph logline.
- **Reject** candidates that duplicate a past episode's company plus angle, so the channel never repeats a topic.

### Stage `topic.score`

Score each candidate 0 to 10 on five measures, using weights from config:

| Measure | Default weight | How it is scored |
| --- | --- | --- |
| Demand | 0.35 | Search YouTube for the company and angle (top 15 results). For each video, outlier ratio = its views ÷ the median views of that channel's last 15 uploads. Score from the median outlier ratio of the top 5 relevant videos (log scale), with a floor on absolute views. |
| Gap | 0.20 | Penalise topics where a strong video (outlier ratio ≥ 3) exists from the last 12 months. Older coverage is fine: a company others have covered is a valid topic if their videos beat their channel averages. |
| Sourceability | 0.20 | Public company with filings on EDGAR scores high. Otherwise, count tier 1 and tier 2 sources found by a quick web search. |
| Story | 0.20 | LLM rubric: one clear decisive moment, stakes in money or jobs, a surprising number, a clear outcome. |
| Evergreen | 0.05 | Will it still be interesting in two years? |

Shortlist the top 5 with full evidence, then stop at `gate.topic`.

### Gate `gate.topic` (dashboard `/topics`)

Show the five candidates: scores, logline, decisive moment, competing videos with outlier ratios and links, and a sourceability summary. Picking one creates or updates the Episode and records an Approval.

### Stage `research.plan`

The LLM writes 10 to 15 research questions mapped to the six beats (see the script format below), and lists the primary sources to look for: specific filings (10-K sections, 8-Ks, proxy statements), court cases, official statistics.

### Stage `research.collect`

- For public companies: pull EDGAR submissions and XBRL facts, and extract the relevant passages, such as revenue by year, segment data and risk-factor language.
- Use web search and fetch for the remaining questions.
- Save every source as a Source with a text snapshot, and every usable passage as a verbatim Excerpt with a locator.
- Tier rules (`config/sources.json`):
  - **Tier 1:** filings, court records, official data, the company's own statements.
  - **Tier 2:** established news outlets and trade press.
  - **Tier 3:** everything else. Tier 3 may add colour but can never support numbers, dates or allegations.
  - Wikipedia is for navigation only and is never cited.
- **Targets** (configurable): at least 8 sources, at least 3 tier 1 for public companies.

### Stage `script.draft`

- Model: Opus 5.5. Output must validate against this schema:

```json
{
  "workingTitle": "string",
  "beats": [
    {
      "id": "cold_open | context | decision | consequences | turn | meaning",
      "chapterTitle": "string",
      "paragraphs": [
        { "id": "p1", "text": "Narration with claim markers like [[c:c3]].", "visualIntent": "chart: revenue 2015-2024", "estSeconds": 24 }
      ]
    }
  ],
  "claims": [
    { "id": "c3", "text": "Revenue peaked at about $4.1 billion in 2019.", "type": "number", "excerptIds": ["e12"] }
  ]
}
```

- **Six beats:**
  1. **Cold open:** the outcome or the most surprising number, under 30 seconds (about 75 words).
  2. **Context:** who, what and when.
  3. **The decision:** the one choice the story turns on. This is the load-bearing beat; don't spread several decisions thinly.
  4. **Consequences:** what followed, with numbers.
  5. **The turn:** the outcome.
  6. **What it means:** what the story reveals about how business works.
- **Writing rules:**
  - 1,500 to 1,800 words, at 150 words a minute.
  - Write for the ear: short sentences, rounded numbers ("about $4 billion").
  - No "in this video" openers, no invented quotes.
  - An open question or reveal at least every 90 seconds.
  - Every factual sentence carries at least one claim marker. Every claim links to Excerpt ids; never to a URL alone.
- `visualIntent` is a short note for the visual planner in milestone 2 (chart, map, timeline, stock, archive). Keep it concrete.

### Stage `script.factcheck`

- Independent check. The verifier gets each claim with only its linked excerpt texts and source metadata, in a fresh context. It never sees the drafting conversation.
- **Verdict per claim:**
  - Numbers, dates and names must match the excerpt.
  - Allegations need 2 independent sources from different publishers, at least one tier 1 or 2.
  - Quotes must be verbatim.
- The output gives a verdict, a note and a suggested correction.

### Stage `script.revise`

- Apply corrections, and cut claims that can't be supported (cut, don't soften). Then re-run the fact-check on changed claims only.
- At most 2 loops. If claims are still unsupported after that, stop and show them to me at the gate.

### Stage `script.lint` (deterministic, no LLM)

Fails when any of these is true:

- Word count is outside 1,500 to 1,800.
- The cold open runs over 30 seconds.
- A paragraph classified as factual has no marker.
- Any claim has a verdict other than `supported`.
- The script uses banned filler phrases (list in config).

### Gate `gate.script` (dashboard `/episodes/[id]/script`)

- A script view with claims highlighted by verdict. Clicking a claim shows its excerpts and links to the source snapshots.
- I can edit text inline. Saving creates a new human ScriptVersion and re-runs fact-check and lint on changed claims only.
- Buttons: approve, request changes (with notes, sent back to `script.revise`), reject.
- Also add `/episodes/[id]/research`: sources grouped by tier, with their excerpts.

### Milestone 1 gate

1. In mock mode, an end-to-end test runs from seed themes to `awaiting_script_approval` and passes lint.
2. In live mode, one real episode: a shortlist of 5, I pick one, at least 8 sources (3 tier 1 if public), a 1,500 to 1,800-word script, every claim supported, approved in the dashboard.
3. The cost ledger shows the episode's total Claude spend. Target: under $8.

## Out of scope for these milestones

Narration, visuals, rendering, thumbnails, Shorts, quality checks beyond script lint, and uploading. The stage names, statuses and Asset table above exist so these slot in later without migrations that break existing data.
