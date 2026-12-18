# The Business Behind Everything: production system

A system that takes a topic all the way to a finished, quality-checked documentary video for the faceless YouTube channel **The Business Behind Everything** (10 to 12-minute stories about one company and the one decision its story turns on). Three human approval checkpoints: topic, script, final video.

## Docs

- [`docs/BUILD_PLAN.md`](docs/BUILD_PLAN.md): the full plan, milestones 0 to 8, with guesses and open questions in section 9.
- [`docs/BUILD_BRIEF.md`](docs/BUILD_BRIEF.md): the detailed spec for milestones 0 and 1 (wins over the plan where they differ).
- [`docs/PROGRESS.md`](docs/PROGRESS.md): build log, kept up to date by Claude Code.

## Getting started

1. Install Docker Desktop, Node 22 or newer, pnpm (`npm install -g pnpm`) and Claude Code. Python and FFmpeg are needed from milestone 2.
2. Clone this repo and open Claude Code in it.
3. Paste:
   > Read docs/BUILD_BRIEF.md and docs/BUILD_PLAN.md. We're starting milestone 0 only. Stay in plan mode and propose an implementation plan for milestone 0, including the dependencies you need and how you'll run the gate test. Don't write code until I approve.
4. Approve the plan, let it build, and check the milestone 0 gate test before moving on.

Keys (`ANTHROPIC_API_KEY`, `YOUTUBE_API_KEY`, `SEC_USER_AGENT`) are only needed from milestone 1, when `PROVIDERS=live`. They go in a local `.env` file, which is never committed.
