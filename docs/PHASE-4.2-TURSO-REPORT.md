# Phase 4.2 — Turso adapter report (2026-12-09) — status PARTIAL
Owner decision: **Turso Free is the primary shared metadata database.** Upstash stays as an optional adapter. Nothing was provisioned, no account/billing/token exists in this project.
## Current Turso Free facts (researched 2026-12-09)
| Item | Finding | Source |
|---|---|---|
| Free plan | 100 databases, 5 GB storage, 500M rows read/month, 10M rows written/month, 3 GB syncs, 1-day point-in-time restore, no audit logs/teams/SSO | https://turso.tech/pricing (and /pricing.md) |
| Card required | "Start free today, no credit card required" | https://turso.tech/pricing.md |
| Quota exhausted (Free) | Pricing FAQ: on Free "you will need to upgrade to a paid plan" (no automatic overage on Free). Help docs: queries beyond quota **fail with the BLOCKED error code** | https://turso.tech/pricing.md ; https://docs.turso.tech/help/ |
| Paid overage | Only on paid plans (Developer $4.99/mo etc.); not enabled here | https://turso.tech/pricing |
| HTTP/SQL API | `POST <db-url>/v2/pipeline`, Bearer token, `execute`/`close`, typed args, `affected_row_count` in results | https://docs.turso.tech/sdk/http/reference |
| Usage monitoring | Platform API exposes org usage (rows read/written, storage bytes) but needs a separate platform token: NOT wired (owner decision) | https://docs.turso.tech/api-reference/organizations/usage.md |
**Caveats.** Older/secondary sources still quote 9 GB / 25M writes / 1B reads / 500 databases: those are superseded; the official pricing page is the reference. The pricing page currently carries a banner that Turso "is joining Supabase"; I did not research what that means for the free plan: **re-check before the owner creates the database.** Vercel-serverless compatibility is by design (stateless HTTPS requests, no driver, no persistent connection) but is NOT TESTED on Vercel. Inactivity/expiry rules for Free: not found in the sources read — UNVERIFIED.
## Implementation (`api/_lib/turso-adapter.js`, no new dependency)
Same 4-method contract + `deleteIfVersion`, `health()`, `migrate()`, `rollbackMigration({confirm:'DROP kv'})`. putIfAbsent = `INSERT … ON CONFLICT DO NOTHING`; compareAndSet = one `UPDATE … WHERE key=? AND version=?` (never read-then-write); list = ordered range scan with `after` cursor (LIKE wildcards are literal); schema CHECK `version >= 1`. Failure classes add `storage_quota_exhausted` (429 or BLOCKED). Token redacted everywhere; https only; no URL credentials. Selected with `TASK_STORE=turso`; missing config throws (never falls back to memory). Health/status states come from a live check (`describeStorage`).
## Evidence (all **MOCKED**: Hrana-compatible stub executing the real SQL on local SQLite; NOT live Turso; local SQLite ≠ remote Turso)
`test/phase-42-turso.test.js` (9 tests) covers: read/write, missing, duplicate create, invalid versions, atomic concurrent CAS across instances, version mismatch, prefix isolation, pagination, ownership, malformed/corrupt rows, network error, timeout, auth failure, quota exhaustion, lost-response-after-commit, reconnection, idempotent migration, rollback with confirmation, two-instance restart recovery, duplicate-step prevention, single-use nonce across instances.
## Not done / next
Live Turso test (needs owner-created free DB; token only in deployment env); Vercel runtime test; usage-warning monitor; real quota-pause behaviour in the run engine (error is classified; mission pause-on-quota wiring NOT done); FileAdapter has no `deleteIfVersion` (journaled-import rollback reports `unsupported` there).


---
> **Correction (2026-12-09, Phase 4.2c):** statements above that HTTP 429 maps to `storage_quota_exhausted` are SUPERSEDED. 429 alone is now `storage_rate_limited`; quota exhaustion is concluded only from documented "blocked"/"quota" wording and is not live verified. See `docs/PHASE-4.2C-REPORT.md`.
