# Working in this repo

- The plan is `docs/BUILD_PLAN.md`; the detailed spec for milestones 0 and 1 is `docs/BUILD_BRIEF.md` (the brief wins where they differ). Read both before planning a milestone.
- Work one milestone at a time: plan mode first, wait for approval, build, run the milestone's gate test, show the result, update `docs/PROGRESS.md`.
- `PROVIDERS=mock` is the default. Tests never call paid or rate-limited APIs.
- Ask before adding any dependency not listed in the brief or approved for the current milestone.
- Look up current API details (Anthropic tool type strings, SDK versions, YouTube quota costs, TTS parameters) in official docs. Don't guess them.
- zod-validate every stage input/output, config file and env var. Database migrations are additive only.
- Every paid provider call goes through the budget guard.
- The app binds to 127.0.0.1 only until dashboard auth exists.
