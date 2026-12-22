> **UPDATE (2026-12-10):** the "NOT DONE: artifact object storage" item is partly addressed by PHASE-4.2E-REPORT.md (architecture + mocked suite; no real adapter). Test counts here (728) are historical; current is in CONTINUATION-HANDOFF-CURRENT.md.

> **HISTORICAL — superseded by `PHASE-4.2F-REPORT.md`.**

# PHASE 4.2d — Engine-level storage guard, backup fault coverage (2026-12-09)

Status: **Phase 4.2 remains PARTIAL.** Evidence labels: MOCKED = in-memory/emulated, not live Turso.

## Baseline
Source archive ALLROUNDER-AI-CONTINUATION-CHECKPOINT__5_.zip, SHA-256 771c944e8b84c1ec351d9bc94b840a50e185d85f4c8e4ad52f936706e9e3afcf, 2,331,361 bytes, 324 entries (309 files, 15 dirs). Hash/size/integrity/extraction verified.
The two PDF test failures reported earlier were an incomplete install (pdfjs-dist@4.10.38 matches lockfile); after `npm ci` the original 701 tests all pass.

## Implemented (PASS, MOCKED)
- api/_lib/storage-guard.js: adapter wrapper. Confirmed storage_quota_exhausted halts storage-dependent work in this server process (local, NOT durable). One health probe per cooldown; recovery clears halt. Ordinary 429 / timeout / auth / corrupt never halt or pause. Lost-response writes flagged outcomeUncertain. No MemoryAdapter or Upstash fallback.
- api/_lib/engine-guard.js: used by core-task, core-action, missions. One bounded pause attempt; reports `persisted` truthfully; flags tools that may have run.
- Pause records carry in-flight task ids; resume treats them as uncertain (needs_attention) unless the stored task is terminal.
- auth.js: under confirmed quota the session still fails closed, but the answer is the truthful quota body (previously a generic session_verification_unavailable made the route-level pause unreachable).
- mission machine: verifying -> waiting_for_external_service allowed. inference: no provider call when registry read hits quota.
- Export: independent count() cross-check (Memory, Turso) detects a silently dropped page. Not a point-in-time snapshot.
- Tests: phase-42d-engine-guard (20), phase-42d-backup-faults (7).

## Results
Full suite 728/728 pass (701 baseline + 27). Production build PASS after changes. npm audit: 3 vulns (xlsx x2 high, no fix; esbuild dev-only moderate). Secret scan: only deliberately fake test fixtures (sk-abcdefghij...), no real .env.

## NOT DONE
Artifact object storage (bytes still local, not globally durable); provider research; Storage-panel browser QA; live Turso verification; audit of the two modified Turso tests and 662->701 reconciliation; comparison with (4).zip; Phases 4.3+; dedicated tests for review and change-application failure stages (covered only generically by the adapter guard).

## Known limits
- Halt is per server process; other serverless instances learn independently on their first failing call.
- A task record can lag an in-flight tool run; unpersisted-pause crash recovery relies on stored records.
- Export is not a snapshot; concurrent changes behind the cursor make it fail (export_incomplete).
- Count cross-check not available for File/Upstash adapters.

## Next task
Stage 5: provider-independent object backend interface for ArtifactStore (byte I/O confined to put/read/remove/cleanupMission), mocked provider contract tests, official provider research (Vercel Blob, Cloudflare R2, Supabase Storage). Then Stage 6 browser QA.

## Rollback
Baseline = the supplied __5_.zip (hash above). Extract it fresh; no migration was performed by this work.
