> **HISTORICAL (2026-12-09).** Superseded by PHASE-4.2D-REPORT.md and PHASE-4.2E-REPORT.md. Its "npm ci blocked / 2 PDF failures" and "route-only quota pause" statements are no longer current. See TEST-COUNT-RECONCILIATION.md.

# Phase 4.2c report — storage correctness + quota-aware missions (2026-12-09)
Status: **PARTIAL checkpoint**. Implemented and MOCK-tested; nothing here is LIVE VERIFIED. Phase 4.2 is NOT closed (see "Not done").

## Baseline (verified, not trusted)
`ALLROUNDER-AI-CONTINUATION-CHECKPOINT (4).zip` — SHA-256 `e5856f59e3ffd68f93132f27be5b68a42b8ff8cb4ae0f8f2ca41b8de71410d34`, 2,288,219 bytes, 318 entries (303 files + 15 dirs), `unzip -t` clean. All independently recalculated: **match**.
Baseline tests (this session, Node v22.23.5, no `npm ci`): **662 run, 660 PASS, 2 FAIL** — both are the PDF tests (`pdfjs-dist` is not installed: `npm ci` is BLOCKED, network disabled for package installs). The earlier "662/662" claim is therefore reproducible only with dependencies installed; here it is 660/662 for an environmental reason. The old 636→635 discrepancy stays unresolved (old `9c458b6f…` archive not supplied).

## Findings fixed (status: IMPLEMENTED + MOCKED tests PASS)
| # | Finding | Fix | Tests |
|---|---|---|---|
| 4.1 | `storage-health.js` said "Missions are paused and preserved" with no wiring | Wording removed. Label now says only what is proven; pause evidence comes from `quota-pause.js` (persisted vs not persisted, process-local) | phase-42c-quota-pause #2,#3 |
| 4.1 | No quota-aware pause | `pauseMissionForQuota` → one CAS write: `waiting_for_external_service` + `externalWait{failureClass,since,message,automaticRetry:false}` + checkpoint; inputs/steps/evidence untouched; idempotent; notification (`waiting_external`) deduped; **if the pause cannot be saved (same DB blocked) nothing is claimed** | #2–#6 |
| 4.1 | Resume | `resume_external` action: live health probe first, reconcile linked tasks (uncertain ⇒ `needs_attention`, never re-queued), duplicate resumes are no-ops, generic `transition → queued` is refused for quota waits (`use_resume`) | #6–#10 |
| 4.2 | Import not crash-safe (write then journal) | Write-ahead journal schema 2: plan all ops (key, kind, prior value+version, SHA-256 of intended value) → per-op `intent` persisted BEFORE mutation → conditional mutate → read-back verify → `confirmed`. `recoverImport` / `recoverAllImports` settle `intent` ops by READING the record (applied / not_applied / conflict). Rollback is journaled, leased (CAS), idempotent, resumable, exclusive; evidence of incomplete rollback kept. Schema-1 journals still roll back | phase-42c-backup: crash boundaries 1–5, rollback crashes (3 points), lost-response (import, import+failed read-back, rollback), concurrent rollback, changed-since, legacy |
| 4.3 | Export silently capped at 1000/prefix | `list(prefix, limit, {after})` added to Memory/File/Upstash (Turso already had it); full pagination, terminal probe, duplicate detection (identical dropped+counted, conflicting ⇒ fail), stalled/unordered cursor ⇒ fail, `maxRecords/maxScanned/maxBytes` ⇒ `export_too_large` (never truncates), `completeness` block, checksum re-verified after assembly. Order is code-point order | 999/1000/1001/3500; overlap; mid-way failure; corrupt; size limits; File adapter; Turso(real SQLite mock) 999/1000/1001/2500 |
| 4.4 | `putIfAbsent` race treated as harmless skip | Re-read after failed create: identical ⇒ skip (not owned, never rolled back); different ⇒ `conflict`, competitor preserved; overwrite uses version-checked CAS | race tests |
| 4.5 | Every 429 ⇒ quota exhausted | `classifyHttp`: 429 alone = `storage_rate_limited`; quota only when the response/statement text contains the documented word "blocked"/"quota"; 401/403 = auth; 5xx = unavailable; timeout; malformed; corrupt. Reads retry ≤2 (backoff, honours Retry-After ≤30 s); quota/auth never retried; writes never auto-retried | turso tests + 2 updated |

## Tests changed (explicit, per directive)
Two pre-existing Turso tests asserted the defect (`429 {}` ⇒ quota). They were **edited, not deleted/skipped**: plain 429 now expects `storage_rate_limited`, and a 429 whose body says the database is blocked expects `storage_quota_exhausted` (test "11-14" and "env selection"). No other test was removed, skipped or weakened.
Count: 662 → **701** (+39: 24 backup/crash/pagination, 11 quota-pause, 4 Turso). Result here: **699 PASS / 2 FAIL (the same two PDF tests, environmental)**.

## Official-source evidence (retrieved 2026-12-09; WebFetch of docs.turso.tech and turso.tech)
- https://turso.tech/pricing.md — Free: 100 DBs, 5 GB, 500 M rows read, 10 M rows written, 3 GB syncs/month, 1-day PITR; "Once you exceed the limit on any single metric … your databases are blocked"; overages not available on Free. The page did not mention inactivity rules.
- https://docs.turso.tech/api-reference/response-codes.md — platform API codes: 200, 401, 402, 403, 409. **No 429 and no BLOCKED wording.** The data-plane (`/v2/pipeline`) response for a blocked database is **not documented** in what was retrieved. Hence quota detection is a wording heuristic and is **NOT LIVE VERIFIED**; an owner-run live test must confirm the real status/body before relying on it.
- NOT researched this session: inactivity/expiry, Turso/Supabase transition, Vercel runtime behaviour, usage-monitoring API, backup specifics.

## Known limitations of this increment (explicit)
- Atomicity is per record (adapter contract has no multi-key transaction). Window: an op interrupted between mutation and confirmation whose record equals the intended value is treated as ours; a concurrent writer storing a byte-identical value in that exact window cannot be distinguished.
- If the primary database is the thing that is blocked, the pause itself usually cannot be persisted; the app then reports "could NOT be saved" and the stored mission stays `running` until a later request pauses it. The in-process pause ledger is lost on restart (labelled so).
- Pause is triggered on the `/api/missions` request path (and any caller of `pauseMissionForQuota`). The background run engine (`run-runtime.js`/orchestrator) has no storage-failure hook yet. NOT DONE.
- Upstash ordered paging (`after`) scans the whole prefix per page (SCAN is unordered): correct but O(n·pages); bounded by `maxScanLimit`.
- FileAdapter cannot `deleteIfVersion` ⇒ created keys are reported `unsupported` on rollback.
- Storage panel does not yet expose "recover interrupted import" (API action `storage_import_recover` exists, tested only indirectly through the library tests).

## Not done in this session (honest list)
Object storage (Vercel Blob / R2 / Supabase research + adapter + contract tests) — NOT STARTED. Storage-panel browser QA, tablet/mobile and a11y checks — NOT TESTED (Vite/Chromium app build blocked: `npm ci` blocked, so `npm run build` is BLOCKED and the real built app could not be loaded). Dependency audit — NOT RUN (no registry access). Phase 4.3 sandbox, 4.4 dev agent, orchestration, background queue, browser companion, F3/F4, G, notifications UI — NOT STARTED. Live Turso — BLOCKED (owner must provision).

## Verdict
Phase 4.2 = **NOT COMPLETE** (acceptance needs object storage, browser QA, full build, live Turso evidence). This is a continuation checkpoint, not a final build.
