# Phase 4.2 — Durable storage: status PARTIAL (updated 2026-12-09, session 2)
**Update:** Turso is now the primary shared store (see PHASE-4.2-TURSO-REPORT.md). Storage status/export/import are wired to `/api/missions` (storage actions) and a Storage panel; imports are journaled and reversible (`rollbackImport`); `deleteIfVersion` added to Memory/Turso/Upstash. The "Not yet wired" and "cannot un-create keys" notes below are SUPERSEDED for adapters with deleteIfVersion; Upstash research is no longer needed (owner chose Turso). ArtifactStore object-storage adapter: NOT STARTED, live provider BLOCKED/unresearched.

Evidence category for everything below: **MOCKED** Redis-compatible endpoint. Live Upstash: NOT TESTED. Nothing provisioned.
## Implemented
- `api/_lib/upstash-adapter.js` hardened: https-only and no embedded URL credentials; failure classes `storage_auth_failed | storage_rate_limited | storage_timeout | storage_unavailable | storage_bad_response | storage_corrupt_record`; token redacted from every error; stored-record validation; SCAN pagination, de-duplication, bounded loop, deterministic order, partial-MGET tolerance, wrong-length MGET rejected; `health()` live PING. A failed call always throws — no fallback to process memory.
- `api/_lib/storage-health.js` `describeStorage()`: status `local_only | not_configured | configured_unreachable | durable_shared | degraded | failed` + capabilities; env vars alone never produce "healthy"; no credentials/URL in output. **Not yet wired to an API route or UI (PARTIAL).**
- `api/_lib/store-backup.js`: versioned export (sha-256 over canonical records), validation (schema, version, checksum, count, key allowlist, ownership), dry run, no overwrite without `approveOverwrite`, idempotent re-run. LIMIT: the adapter contract has no delete, so a mid-import failure cannot un-create keys; it returns exact written/overwritten lists (`partial_failure`). **Not yet exposed via API/UI.**
- `test/phase-42-storage.test.js`: 13 tests covering fault list items 1-13 plus export/restore and two-instance restart recovery over a shared mock backend (mission, run link, checkpoints, artifact ref, notification dedupe, idempotent claim, ownership).
## Not done (next)
ArtifactStore object-storage adapter + contract tests (Vercel Blob research NOT re-verified); Upstash free-plan facts for the owner decision NOT yet researched (web research required before asking); API route/UI for health & export/import; live backend-restart test.


---
> **Correction (2026-12-09, Phase 4.2c):** (1) the claim "missions are paused and preserved" was never wired and has been removed; (2) the journaled import described here wrote the record before updating the journal and was not crash-safe — replaced by a write-ahead journal (see `docs/PHASE-4.2C-REPORT.md`); (3) `exportMetadata` no longer caps at 1000 records per prefix. This report is HISTORICAL for those points.
