# Build plan: The Business Behind Everything production system

**Version:** 1 (draft, 18 December 2026)
**Reads with:** `BUILD_BRIEF.md` (the detailed spec for milestones 0 and 1). Where the two differ, the brief wins for milestones 0 and 1.
**Audience:** Claude Code, working through the repo milestone by milestone, and Taro, approving each step.

Items marked **[GUESS]** are assumptions made while drafting this plan. They are collected in section 9. Taro should confirm or change them before the milestone that depends on them starts.

---

## 1. How Claude Code should use this plan

1. Keep this file in the repo as `docs/BUILD_PLAN.md`, next to `docs/BUILD_BRIEF.md` and `docs/PROGRESS.md`.
2. Work one milestone at a time. For each milestone:
   1. Enter plan mode. Re-read this plan's section for the milestone, the brief (for M0 and M1), and `docs/PROGRESS.md`.
   2. Propose a concrete implementation plan: files, schema changes, new dependencies, tests. Wait for Taro's approval.
   3. Build in the task order listed. Commit after each task with a clear message.
   4. Run the milestone's gate test. Show Taro the result (test output plus a short manual demo script).
   5. Update `docs/PROGRESS.md`: what was built, decisions, open questions, and the [GUESS] items the milestone resolved.
   6. Do not start the next milestone until Taro says the gate passed.
3. Standing rules (from the brief, they apply to every milestone):
   - `PROVIDERS=mock` is the default. Tests never call paid or rate-limited APIs. Every provider has a mock and record/replay fixtures.
   - Ask before adding any dependency not already approved. Section 8 lists the dependencies each milestone is expected to need, so Taro can approve them in one go.
   - Look up current API details (Anthropic tool type strings, SDK versions, TTS and stock API parameters, YouTube quota costs) in official docs. Never guess them.
   - Every stage input and output, config file and env var is validated with zod.
   - Database migrations are additive only. Never drop or rename a column that holds data; add a new one and backfill.
   - Every paid call goes through the budget guard.

---

## 2. What the finished system does

Topic in, finished and quality-checked video out, with three human checkpoints.

```
 seed themes / typed topic
        │
 [M1] topic.discover → topic.score → ◆ gate.topic
        │
 [M1] research.plan → research.collect
        │
 [M1] script.draft → script.factcheck ⇄ script.revise → script.lint → ◆ gate.script
        │
 [M2] scenes.plan → voice.generate
        │
 [M3] visuals.plan → visuals.generate
        │
 [M4] render.assemble
        │
 [M5] packaging.generate → shorts.cut
        │
 [M6] qa.run → ◆ gate.final
        │
 [M7] publish.upload
```

◆ = human approval gate. The pipeline stops and the episode status becomes `awaiting_<gate>_approval`.

### Stage table

| Stage | Milestone | Paid | Gate | Main output (stored under `data/episodes/<id>/`) |
| --- | --- | --- | --- | --- |
| `topic.discover` | M1 | yes (LLM) | no | 25 TopicCandidates |
| `topic.score` | M1 | yes (LLM, YouTube quota) | no | scores + evidence, top 5 shortlisted |
| `gate.topic` | M1 | no | yes | Approval, Episode created |
| `research.plan` | M1 | yes | no | `research/plan.json` |
| `research.collect` | M1 | yes | no | Sources, Excerpts, `sources/*.txt` snapshots |
| `script.draft` | M1 | yes (Opus) | no | ScriptVersion v1 |
| `script.factcheck` | M1 | yes (Sonnet) | no | Claim verdicts |
| `script.revise` | M1 | yes | no | ScriptVersion vN (max 2 loops) |
| `script.lint` | M1 | no | no | lint report |
| `gate.script` | M1 | no | yes | Approval, locked script version |
| `scenes.plan` | M2 | yes (LLM) | no | `scenes/plan.json` (scene list with timing targets) |
| `voice.generate` | M2 | yes (TTS) | no | narration audio, word timings, captions |
| `visuals.plan` | M3 | yes (LLM) | no | `visuals/plan.json` (one visual spec per scene) |
| `visuals.generate` | M3 | maybe (stock/AI) | no | Assets with licence records |
| `render.assemble` | M4 | no (local CPU) | no | `render/master.mp4`, `render/preview.mp4` |
| `packaging.generate` | M5 | yes (LLM) | no | titles, description, chapters, tags, thumbnails |
| `shorts.cut` | M5 | yes (LLM, small) | no | 2–3 vertical Shorts |
| `qa.run` | M6 | no (mostly) | no | `qa/report.json` |
| `gate.final` | M6 | no | yes | Approval |
| `publish.upload` | M7 | no (quota only) | no | YouTube video id, uploaded as private or scheduled |

---

## 3. Cross-cutting conventions (decide once in M0, reuse everywhere)

### 3.1 Stage contract
As in the brief: `name`, `version`, `inputSchema`, `outputSchema`, `isGate`, `paid`, `run(ctx)`. Add two fields now so later stages don't need engine changes:
- `runtime: "node" | "python" | "remotion" | "ffmpeg"` — which executor runs it (informational in M0, used from M2).
- `estimateCost(input, config) → UsdEstimate` — lets the budget guard and the dashboard show a projected episode cost before a run starts. Free stages return 0.

`ctx` gives each stage: `episodeId`, `runId`, `logger`, `storage`, `providers`, `budget`, `config`, `db`, and `exec` (a helper to run subprocesses, see 3.3).

### 3.2 Storage layout
All stage artefacts go through the `Storage` interface, keyed like:
```
episodes/<episodeId>/<stage>/<runId>/...      raw outputs per run
episodes/<episodeId>/sources/<sourceId>.txt   text snapshots
episodes/<episodeId>/assets/<assetId>.<ext>   visuals, audio, music
episodes/<episodeId>/render/...               master, preview, shorts, thumbnails
```
Outputs are referenced by `outputRef` (storage key), never by absolute path, so `S3Storage` drops in later.

### 3.3 Python and binary helpers (from M2)
- Python helpers live in `tools/py/<helper>/` with their own `pyproject.toml`, managed by `uv` **[GUESS]**.
- Contract: the worker writes a JSON request file, runs `python -m <helper> --in req.json --out res.json`, reads and zod-validates the result. Non-zero exit = failure; exit code 75 = retryable.
- Remotion lives in `apps/render` (a separate workspace package with its own compositions). FFmpeg is called via the same `exec` helper.
- A `doctor` script (`pnpm doctor`) checks that Docker, Python, uv, FFmpeg and the Remotion browser are present, and prints what is missing. Add it in M0 with the Node checks only, extend it each milestone.

### 3.4 Config files (grow over time)
| File | Added in | Contents |
| --- | --- | --- |
| `brand/brand-kit.json` | M0 | colours, fonts, narrator voice id, chart style, image style, logo, lower-third style |
| `config/pricing.json` | M0 | provider prices, source URL, date checked |
| `config/scoring.json` | M1 | weights, thresholds, seed themes |
| `config/sources.json` | M1 | tier rules, domain lists |
| `config/models.json` | M1 | model per stage |
| `config/writing.json` | M1 | word limits, banned phrases, pacing rules |
| `config/voice.json` | M2 | TTS provider, voice settings, pronunciation dictionary |
| `config/visuals.json` | M3 | visual kinds allowed, stock providers, licence allow-list, AI image policy |
| `config/render.json` | M4 | resolution, fps, loudness target, music library path |
| `config/qa.json` | M6 | QA thresholds |
| `config/publish.json` | M7 | default privacy, category, schedule rules, disclosure settings |

### 3.5 Status enum
Generate the Episode status enum from the stage registry (`<stage>_running`, `<stage>_failed`, `awaiting_<gate>_approval`, `paused_budget`, `published`, `rejected`) so adding a stage doesn't require hand-editing the enum. Create all values in M0 even though most are unused until later.

### 3.6 Human edits and re-runs
Any gate can send the episode back to an earlier stage with notes. Re-running a stage with a changed input produces a new idempotency key; unchanged downstream inputs are reused. This is what makes "edit one paragraph, re-render" cheap later.

---

## 4. Milestone 0: foundation

**Spec:** brief, "Core architecture (milestone 0)". Summary of the task order:

1. Repo scaffold: pnpm workspaces, strict TypeScript, ESLint + Prettier, vitest, `docker-compose.yml` (Postgres, Redis, bound to 127.0.0.1), `.env.example`, env validation with zod, `pnpm doctor`.
2. `packages/db`: full Prisma schema from the brief (all tables, including Asset), first migration, seed script.
3. `packages/storage`: `Storage` interface + `LocalStorage` + tests.
4. `packages/core`: stage registry, idempotency key hashing, pipeline engine, retry classifier, budget guard, cost ledger, pino logger with redaction.
5. `apps/worker`: BullMQ queues, orchestrator (enqueue next stage, stop at gates), resume on restart, graceful shutdown.
6. `packages/providers`: interfaces and mocks for LLM, YouTube, EDGAR; record/replay fixture harness. Live adapters can be stubs that throw "not implemented" until M1.
7. `apps/web`: `/episodes`, `/episodes/[id]`, `/admin/queues` (Bull Board).
8. Dummy stages A, B, C and the gate test.
9. `docs/PROGRESS.md` with the "auth required before remote hosting" note.

**Gate:** the brief's five-point test, automated plus manual demo.

---

## 5. Milestone 1: research and script

**Spec:** brief, "Milestone 1". Summary of the task order:

1. Live providers: `AnthropicProvider` (Messages API, web search and web fetch server tools, usage → cost), `YouTubeProvider` (with quota tracking), `EdgarProvider` (User-Agent, under 10 req/s). Optional `ClaudeCliProvider`.
2. Config files: `scoring.json`, `sources.json`, `models.json`, `writing.json`.
3. `topic.discover` + duplicate check against past episodes.
4. `topic.score`: demand and gap from YouTube outlier ratios, sourceability from EDGAR + quick search, story and evergreen from LLM rubric.
5. `/topics` gate page.
6. `research.plan`, `research.collect` (EDGAR extraction, web search/fetch, Source + Excerpt with snapshots, tier assignment).
7. `script.draft` (schema-validated JSON, Opus 5.5).
8. `script.factcheck` (fresh context, excerpts only), `script.revise` (max 2 loops), `script.lint`.
9. `/episodes/[id]/script` gate page with inline editing, and `/episodes/[id]/research`.
10. Mock end-to-end test, then one live episode with Taro.

**Gate:** the brief's three-point test. Target spend under $8 of Claude per episode.

**Addition to the brief (recommended):** in `script.draft`, also produce a `pronunciations` list (company names, executives, tickers, foreign words) with suggested phonetic spellings. M2 needs it, and the drafter has the context to make it.

---

## 6. Milestones 2 to 7: the rest of the pipeline

Each section gives the goal, the stages, the work, schema additions, and the gate.

### Milestone 2: scenes and narration

**Goal:** from an approved script to finished narration audio with word-level timings and captions.

**Stage `scenes.plan`** (LLM, Sonnet 5.5, plus deterministic checks)
- Split each paragraph into scenes of roughly 4 to 12 seconds, one visual idea each. Each scene carries: `id`, `beatId`, `paragraphId`, `narrationText` (exact substring of the approved script), `visualIntent` (refined from the paragraph's), `claimIds`, `targetSeconds`.
- Deterministic check: concatenating all scene narration must reproduce the approved script text exactly. No rewriting of narration at this stage.
- Add chapter markers at each beat boundary.

**Stage `voice.generate`**
- `TtsProvider` interface with a live adapter and a mock (mock returns silent audio of the estimated length plus fake timings).
- Live adapter: **ElevenLabs [GUESS]** (good documentary voices, returns character-level timestamps). Alternatives to keep possible behind the same interface: OpenAI TTS, a local open-source model. Voice id comes from `brand-kit.json`.
- Generate per paragraph, not whole-script, so a human edit to one paragraph only re-voices that paragraph (idempotency handles this).
- Apply the pronunciation dictionary (`config/voice.json` + the script's `pronunciations`) before sending text.
- Python helper `tools/py/align`: forced alignment of each audio file against its text to get word-level timings (for example with a Whisper-based aligner **[GUESS]**). Skip this step if the TTS provider already returns reliable word timestamps; keep it as a fallback and as a check (see QA).
- Concatenate paragraphs with configurable pauses (longer at beat boundaries), normalise loudness, export `narration.wav` and per-scene start/end times.
- Generate `captions.srt` and `captions.vtt` from word timings (max 2 lines, about 42 characters a line).
- Write actual durations back to scenes. If total narration is outside 10 to 12 minutes, flag it on the dashboard (do not fail).

**Dashboard:** `/episodes/[id]/voice`: play the full narration and each paragraph, re-voice a paragraph, edit pronunciations.

**Schema additions:** `Scene` table (id, episodeId, scriptVersionId, order, beatId, paragraphId, narrationText, visualIntent, claimIds JSON, startMs, endMs). Narration files stored as Assets (`kind = narration`).

**Gate (M2):**
1. Mock mode: approved script → scenes → narration with timings, captions and scene times, end-to-end.
2. Editing one paragraph re-voices only that paragraph (check CostEntries).
3. Live mode: one real episode voiced, timings within ±100 ms of the audio on a manual spot-check of 10 words, cost recorded.

### Milestone 3: visuals

**Goal:** every scene has a licensed, attributed visual ready for rendering.

**Approach (confirmed by Taro, 18 Dec 2026):** lead with visuals the system can make itself and that are always accurate and free of licence risk, and use outside imagery as support:

| Visual kind | Source | Paid |
| --- | --- | --- |
| `chart` | Built from Excerpt data (XBRL facts, figures in sources). Rendered as an animated Remotion component in the brand style. | no |
| `timeline` | Dates from claims. Remotion component. | no |
| `map` | Locations from the script. Remotion component over open map data (Natural Earth) **[GUESS]**. | no |
| `document` | A highlighted crop of the actual source snapshot (filing text, court record), rendered as a "document on screen" card. Strong for credibility. | no |
| `quote` / `number` / `title` cards | Typography cards in brand style. | no |
| `stock` | Stock footage and photos through a `StockProvider` (Pexels and Pixabay have free APIs **[GUESS]**). | no / maybe |
| `archive` | Wikimedia Commons and public-domain archives, only with a machine-readable licence that is on the allow-list. | no |
| `ai_image` | Optional, off by default. Only for abstract or illustrative scenes, never for real people, logos or events presented as real. | yes |

**Stage `visuals.plan`** (LLM, Sonnet 5.5)
- For each scene, choose a visual kind and write a typed spec: chart spec (series, units, years, linked excerpt ids), timeline events, map points, document crop (sourceId + text range), card text, or stock search query with must/must-not terms.
- Rules: any number shown on screen must come from a `supported` claim's excerpt. No real person's face from stock pretending to be that person. Aim for a visual change at least every 6 to 8 seconds.

**Stage `visuals.generate`**
- Data visuals: build and validate the props for Remotion components; render a still preview for the dashboard.
- Stock/archive: search, rank candidates (LLM with vision on thumbnails, Haiku 5.5), download the chosen one, store as an Asset with `licence`, `attribution`, `sourceUrl`, `contentHash`.
- Licence gate: assets whose licence isn't on the allow-list in `config/visuals.json` are rejected automatically.

**Dashboard:** `/episodes/[id]/visuals`: storyboard grid, one tile per scene with its narration, chosen visual, alternatives and a "swap" button.

**Schema additions:** `VisualSpec` table (sceneId, kind, spec JSON, assetId?, status). Asset table is already there.

**Gate (M3):**
1. Mock mode end-to-end with fixtures for each visual kind.
2. Every on-screen number traces to a supported claim (automated test).
3. Every external asset has a licence on the allow-list and an attribution string.
4. Live mode: one real episode's storyboard, reviewed by Taro.

### Milestone 4: rendering

**Goal:** a 1080p master video assembled from narration, visuals, music and captions.

**Stage `render.assemble`**
- `apps/render`: Remotion project with a root `Episode` composition that takes the scene plan, timings, visual specs and asset paths as props.
- Components: chart, timeline, map, document, cards, stock/archive with gentle motion (Ken Burns), chapter title cards, lower thirds, source citation strip (small on-screen source label when a claim is shown), end screen with space for YouTube end-screen elements (last 20 seconds).
- Audio: narration plus a music bed from a local licensed music library folder **[GUESS: Taro supplies the tracks, e.g. from a subscription library]**, ducked under the voice. Final mix through FFmpeg: loudness normalised to about -14 LUFS integrated, true peak below -1 dBTP **[GUESS, verify against current YouTube guidance]**.
- Output: `master.mp4` (1920×1080, 30 fps, H.264, AAC) and a low-resolution `preview.mp4` for fast review.
- Render locally first. Remotion Lambda or another cloud renderer only later, behind the same stage.
- Check the Remotion licence terms for Taro's situation before relying on it **[GUESS: free for individuals, verify]**.

**Dashboard:** `/episodes/[id]/render`: player for the preview and master, per-scene jump links, "re-render from scene N" (only changed scenes re-render if render chunking is used; full re-render is fine for v1).

**Gate (M4):**
1. Mock mode renders a short (60-second) test episode end to end in CI-friendly time.
2. Visual timing: scene cuts land within one frame of the scene start times.
3. Live mode: one real episode rendered; Taro watches it.

### Milestone 5: packaging and Shorts

**Goal:** everything needed around the video to publish it.

**Stage `packaging.generate`** (LLM, Sonnet 5.5, plus Remotion stills)
- 5 title options under 70 characters, each tied to the decisive moment, no clickbait that the video doesn't pay off.
- Description: hook paragraph, chapters (generated from beat timestamps, first at 0:00), full source list grouped by tier with URLs, asset attributions, AI-use note **[GUESS: see policy notes]**.
- Tags, category, default language.
- Thumbnails: 3 options rendered as Remotion stills from templates in the brand kit (big number or short phrase + company visual). 1280×720, under 2 MB.
- Pinned comment draft.

**Stage `shorts.cut`**
- LLM picks 2 to 3 self-contained moments (the cold open is usually one), each with a hook in the first 2 seconds.
- Re-render as vertical 1080×1920 compositions from the same scene data (not a crop of the master), with burned-in captions, under the current YouTube Shorts length limit (look it up).

**Dashboard:** `/episodes/[id]/package`: pick a title and thumbnail, edit the description, preview Shorts.

**Gate (M5):** mock end-to-end; chapters match the master's real timestamps; thumbnail and description pass the size and length checks; one live episode packaged.

### Milestone 6: quality checks and final gate

**Goal:** an automated QA report, then Taro's final approval.

**Stage `qa.run`** (deterministic first, LLM only where noted). Each check is pass / warn / fail, configured in `config/qa.json`:

- **Content integrity:** narration in the render matches the approved script (transcribe the master with the alignment helper and diff, warn above a small word error rate); every claim is still `supported`; every on-screen number traces to a supported claim; no Tier 3 source supports a number, date or allegation.
- **Audio:** integrated loudness and true peak in range; no clipping; no silence longer than 2 seconds outside planned pauses; music never louder than voice.
- **Video:** duration 10 to 12 minutes; no black or frozen frames longer than 1 second; resolution, fps and codec as configured; captions in sync (sample-based check).
- **Rights:** every Asset has an allow-listed licence and attribution; attributions appear in the description; music tracks are from the licensed library.
- **Packaging:** title length, description length, chapters valid (first at 0:00, at least 3, each at least 10 seconds), thumbnail size.
- **Policy (LLM-assisted, Sonnet 5.5):** allegations are attributed ("according to the SEC complaint…") rather than stated as fact; no defamatory phrasing about living people; no invented quotes. Output is warnings for Taro, not an automatic pass.

**Gate `gate.final`** (dashboard `/episodes/[id]/final`): master player, QA report with jump links to the timestamp of each issue, chosen packaging, cost summary. Approve, request changes (route back to the right stage), or reject.

**Gate (M6):** a fixture episode with planted defects (a clipped segment, a black gap, an unsupported number, a missing licence) fails exactly those checks; a clean fixture passes; one live episode goes through the final gate.

### Milestone 7: publishing

**Goal:** upload the approved episode to YouTube, safely.

**Stage `publish.upload`**
- Needs OAuth 2.0 for Taro's channel (the M0–M1 API key is read-only public data). Store the refresh token encrypted; add a one-time "connect channel" flow on the dashboard.
- Upload with resumable upload, as **private** or **scheduled** by default, never public directly **[GUESS]**. Set title, description, tags, category, language, made-for-kids = no, and the altered/synthetic content disclosure as configured.
- Upload captions, set the thumbnail, then upload Shorts.
- Track quota: uploads are expensive in quota units (look up current costs). Block the run if the daily quota wouldn't cover it.
- Record the video id and URL on the Episode; status `published` (or `scheduled`).

**Gate (M7):** mock-mode test against a fake YouTube API; one live upload as private to Taro's channel, checked by Taro in YouTube Studio.

---

## 7. Milestone 8 and later: hardening and growth (optional, order to be decided)

- **Auth** on the dashboard (required before any remote hosting).
- `S3Storage` (or Cloudflare R2) and a hosted deployment.
- **Analytics loop:** pull each published video's views, retention and CTR (YouTube Analytics API) and feed them back into topic scoring weights and the title/thumbnail templates.
- **Batch mode:** run several topics to the topic gate overnight.
- **Cost reports:** spend per stage across episodes, cheapest model that keeps quality.
- **Backups** for Postgres and the `data/` folder.

---

## 8. Dependencies to pre-approve, by milestone

Listed so Taro can approve each milestone's set at once. Exact packages and versions to be confirmed by Claude Code against current docs.

| Milestone | Expected new dependencies |
| --- | --- |
| M0 | Everything in the brief's stack table: Next.js, BullMQ, ioredis, Bull Board, Prisma, zod, pino, vitest, Docker images for Postgres and Redis |
| M1 | Anthropic TypeScript SDK; an HTML-to-text extractor for source snapshots; a rate limiter (e.g. `bottleneck`) |
| M2 | TTS provider SDK or plain HTTP; Python 3.12 + `uv`; an alignment model package; FFmpeg (system binary) |
| M3 | Remotion (for data visuals and stills); a stock API client or plain HTTP; map data (Natural Earth) |
| M4 | Remotion renderer + headless Chrome it downloads; FFmpeg |
| M5 | none beyond M3–M4 |
| M6 | FFmpeg filters only (loudness, black/freeze detection); reuse the alignment helper |
| M7 | Google APIs client with OAuth for YouTube Data API v3 |

---

## 9. Guesses and open questions

| # | Guess made in this plan | Affects | Change it if… |
| --- | --- | --- | --- |
| G1 | **Confirmed 18 Dec 2026:** visuals lead with self-made data visuals and document cards, with free stock and public-domain archive as support; AI images off by default | M3, M4 | (decided) |
| G2 | Narration uses ElevenLabs behind a `TtsProvider` interface | M2, costs | Taro prefers another provider, a local model, or their own recorded voice |
| G3 | Episode cost cap of $10 covers voice and visuals too | budget | Claude ($8 target) plus TTS will likely exceed $10. Either raise the cap (for example to $15) or count subscription-based TTS at an amortised rate |
| G4 | Python helpers managed with `uv` | M2+ | Taro prefers plain pip/venv or conda |
| G5 | Music comes from a local folder of tracks Taro has licensed | M4 | Taro wants generated music or no music |
| G6 | Upload is automated, but always private or scheduled; Taro makes it public | M7 | Taro wants to upload manually (M7 then becomes "export a publish kit") |
| G7 | Loudness target about -14 LUFS, true peak below -1 dBTP | M4, M6 | Current YouTube guidance says otherwise |
| G8 | Rendering runs locally on Taro's machine | M4 | Taro wants cloud rendering from the start |
| G9 | Shorts are part of v1 (M5) | M5 | Taro wants long-form only at first |
| G10 | English only, one channel | all | Other languages or channels are planned |

### Policy and risk notes (verify before M5–M7)
- **YouTube monetisation:** faceless channels using AI narration are reviewed under YouTube's policy on mass-produced or repetitive ("inauthentic") content. The strongest protection is what this plan already pushes for: original research, real sources, a human editorial pass at three gates, and distinct scripts. Check the current policy wording before launch.
- **Synthetic content disclosure:** YouTube asks creators to disclose realistic altered or synthetic content. Narration by a synthetic voice and abstract illustrations may or may not require it; check the current rules and set `config/publish.json` accordingly.
- **Defamation:** the two-source rule for allegations and the attribution check in QA reduce risk. Episodes about living people's misconduct deserve an extra human read at the script gate.
- **Copyright:** document cards quote public records; stock and archive use is restricted to allow-listed licences; no clips from other YouTubers or news broadcasts.

---

## 10. Rough cost per episode (estimate, to be replaced by real ledger data)

| Item | Estimate | Notes |
| --- | --- | --- |
| Claude, topic to approved script (M1) | under $8 | Brief's target |
| Claude, scenes, visuals plan, packaging, Shorts, QA (M2–M6) | about $1–2 **[GUESS]** | Mostly Sonnet and Haiku |
| Narration, ~1,700 words / ~10,000 characters | about $2–5 or a monthly subscription **[GUESS]** | Depends on provider and plan |
| Stock / archive | $0 with free sources | Paid library would add a subscription |
| Rendering | $0 locally | Electricity and time only |
| **Total** | **about $11–15** | Above the $10 default cap: see G3 |
