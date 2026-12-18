# Working on TBBE Studio

Read `docs/BUILD_BRIEF.md` for the plan and `docs/PROGRESS.md` for what's done and why. Keep PROGRESS.md updated as you work: what was built, decisions, open questions.

## Commands

- `pnpm test` runs unit tests; `pnpm test:integration` needs `docker compose up -d`.
- `pnpm typecheck` must pass before a commit.
- After changing `packages/db/src/schema.ts`, run `pnpm db:generate` and commit the new SQL migration. Never edit an applied migration.

## Rules

- **Database is Drizzle, not Prisma.** The brief originally said Prisma; it was switched because Prisma downloads native engines at install time. Don't reintroduce Prisma.
- **No paid calls in tests.** Use the mocks in `@tbbe/providers` (`PROVIDERS=mock`). Live calls only in manual runs.
- **All LLM calls go through `callLlm` / `callLlmJson`** in `@tbbe/core`, so the budget guard checks the spend cap first and the cost ledger records actual usage. Other paid calls must use `ctx.budget.charge()` then `ctx.budget.record()`.
- **Stages are registered in `packages/stages/src/index.ts`** and must use a name from `STAGE_NAMES` in `packages/core/src/stages.ts`. Bump a stage's `version` when its logic changes, so earlier outputs aren't reused.
- **Stage inputs and outputs are zod schemas.** Outputs are stored as JSON; a stage with the same episode, version and input is reused instead of re-run.
- **Errors:** throw `RetryableError` for transient failures, `FatalError` for anything retrying won't fix. Unknown errors fail fast on purpose.
- **Never publish without an approval.** Uploading is a later milestone and must only run after the final gate.
- **Secrets** live in `.env` only. Never log them; error messages must not include request URLs that carry keys.
- **Look up current API details** (Anthropic tool types, SDK versions) in official docs; `config/providers.json` holds the tool type strings.
- The web app never runs stage code: it writes to the database and sends control jobs (`sendControl`) to the worker.
