# Provider fixtures

Recorded provider responses for record/replay tests, one folder per provider
(`<provider>/<method>-<requestHash>.json`). Tests replay them and never call a live API. A
missing fixture is an error, not a live call.

Record a fixture once with `PROVIDERS=live FIXTURES=record` (that run calls the real API and
may cost money). Secrets are redacted before writing. Live adapters and their fixtures arrive
in milestone 1.
