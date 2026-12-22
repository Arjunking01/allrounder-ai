# Phase 4.2k — Exhaustive C2/C3 audit, audit-scope verification, font request (2026-12-12)

**Phase 4.2: PARTIAL. Phase 4.3 NOT started.** Labels: MOCKED = in-memory adapters/mocks; EMULATED = Turso Hrana/SQLite emulator; PRODUCTION-BUNDLE TESTED = real Vite bundle + real api handlers (emulated Turso); LIVE-TESTED = none.

## Starting source
Checkpoint (15) = `ALLROUNDER-AI-CONTINUATION-CHECKPOINT.zip`, 9,965,140 bytes, SHA-256 `d3c33e3f2e805b4704cc8b9cb8d396f7ac550aeb901e77b117b6a20dc538c8e6` — exact match. ZIP test PASS; 460 entries (440 files + 20 dirs); manifest 439/439 PASS; no unlisted files; 4.2j report/tests/evidence present. Provenance: no fresh "(15)" upload was present in this session; the identical file was found in the workspace outputs folder (hash-verified) and used.

## Findings fixed (each with a regression test)
| # | Area | Defect | Fix | Test |
|---|---|---|---|---|
| C2-1 | stale preview | `approveOverwrite` was a blanket boolean: a record changed after the preview would be overwritten under approval given for a different conflict set (journaled/reversible, but unseen by the user) | optional `expectedConflicts` bound to the preview; mismatch -> `preview_stale` (409), nothing written, no journal; UI sends it | phase-42k-import-hardening |
| C2-2 | import size | no record cap on import (export caps at 50,000) | `too_many_records` rejection | same |
| C3-1 | local put | metadata write that THROWS after `rename()` left orphan bytes | remove bytes only if metadata is definitely absent; keep when present/unknown | phase-42k-artifact-local-consistency |
| C3-2 | local remove | tombstone CAS result ignored: bytes deleted while metadata stayed `stored`, remove reported true | check CAS, throw 409 before deleting | same |
| C3-3 | local dup | identical re-upload returned `duplicate:true` even when bytes were gone (temp dir cleared / other instance) so a user could never re-store them; read then failed `bytes_missing` | verify bytes (stat+size); mark stale row `failed(bytes_missing)`, re-store | same |
| C3-4 | key hygiene | metadata key and `#allRows` prefix used an unvalidated mission id | validate with the id regex | same |
All six reproduced as failing tests BEFORE the fix. Existing state machine and conflict semantics unchanged.

## C2 review (api/_lib/store-backup.js, storage-actions.js, StoragePanel.jsx, ImportRecovery.jsx, missions.js route)
| Area | Inspected | Existing tests | Added | Result |
|---|---|---|---|---|
| Export enumeration/pagination | `exportMetadata`, `listAllPages` (cursor order, dup handling, terminal probe, independent `count`, caps) | phase-42c/42g | — | OK: cannot silently truncate; refuses incomplete/stalled/unordered |
| Owner isolation | `belongs()`; value-owned prefixes scan ALL owners then filter | 42c/42d | — | OK. Note: `mission:`/`task:` scans are global -> `maxScanned` can refuse exports as total data grows (availability only) |
| Secret filtering | export has no field-level redaction; relies on prefix allowlist (notif, mission, task, grant, orun, skill, idem, mission-import) | — | — | LIMITATION: records are exported verbatim; bundle must be treated as sensitive |
| Import validation | `validateImport` (schema, version, owner, checksum, count, dup keys, key allowlist, ownership) | 42c | rejection matrix: 9 problems + junk inputs, each leaves no journal and no data change | OK; C2-2 fixed |
| Preview/confirm | `storage_import_preview` read-only; apply requires `confirm:true` at server (QA: 400 without); overwrite needs approval | 42, QA | stale-preview guard | C2-1 fixed |
| Server boundary | tamper / foreign owner POSTed directly to apply | QA 4.2j | — | PASS 400, nothing written |
| Journal/mutation lifecycle | intent -> mutation -> verify read -> confirm; CAS on every journal save; lease; thrown-write reconcile | 42c/42d/42f (crash points) | — | OK |
| Recovery | `recoverImport` (CAS journal, reads real records), `recoverAllImports`, concurrent/duplicate -> `journal_conflict` 409 | 42f incl. simultaneous | QA server-side attempt count = 1 for double tap | OK |
| Rollback/conflict | `rollbackImport` | 42d, 42f, 4.2j | pinned both documented cases | OK (conflict op -> may end `rolled_back`, `needsAttention` true; confirmed-then-changed -> `rollback_incomplete`) |
| Lost response/transport replay | idempotent: `alreadyRolledBack`, CAS lease | QA | — | OK: 1 app request, 3 server attempts (Chromium replays), one logical effect |
| Quota/outage | adapter quota/503 during import and recovery | 42d, QA | — | OK: no success claim, stored state unchanged |
**Architectural finding (not changed): owner identity is a per-login random session id** (`api/_lib/auth.js` `token()` mints `sid` = 12 random bytes on every login; 7-day cookie). All storage ownership, export `owner` and import `owner_mismatch` use it. Consequence: a backup can only be restored in the SAME login session; after logout/expiry/new login, previously stored shared records are unreachable by the new session. This predates 4.2 but limits the practical value of backup/restore and shared persistence. Fixing it means introducing a stable owner id plus migration — an architecture decision, out of scope. **Owner decision required before 4.3.**
Other limitations: import accepts `grant:`/`skill:` records without domain re-validation (owner-only, checksum is unkeyed so it is integrity not authenticity); import preview shows counts, not contents.

## C3 review (artifact-store.js, artifact-backends.js, artifact-runtime.js, missions.js callers)
| Area | Inspected | Result |
|---|---|---|
| Ownership/authz | `meta()` owner check -> not_found (no oracle); `put` requires ownership-checked mission; key recomputed from verified owner; blob/mission ids regex-validated | OK; C3-4 |
| Filesystem safety | `inside()` containment, `safeName`, mode 0700/0600, tmp+rename, pre/post-write checksum, read checksum, `sweepTmp` | OK; C3-1 |
| Metadata/byte consistency | put/remove/dup/read/cleanup local path | C3-1, C3-2, C3-3 fixed |
| Object path | intent-first metadata, dup marker claim, uncertain write stays `uploading`, head verify, reconcile, tombstone-then-delete | OK (MOCKED provider; no real provider exists) |
| Pagination | `#allRows`, `ObjectBackend.listAll` (cursor guards, caps, out-of-prefix) | OK, tested 42g |
| Provider contract | put/get/head/delete/list, timeouts, read-only retries, writes never retried, error classes, secret-safe messages | OK, contract tests in suite |
| Fail-closed selection | executed: unset/""/local/LOCAL -> local-only; object/OBJECT/s3/memory/objectx -> `artifact_backend_unavailable` 503 | PASS |
Limitations: quota check is read-then-write (concurrent uploads can overshoot slightly); local duplicate detection is not atomic across concurrent identical uploads; local mode is host-local and not durable on serverless.

## npm audit scope (investigated)
`npm audit` and `npm audit --include=dev` both: 0 vulnerabilities. omit=[] include=[] NODE_ENV unset. Vite 6.4.6, esbuild 0.25.12 installed, lockfile consistent, zero `xlsx` entries. "prod 66 / dev 0" is npm's classification: `@vitejs/plugin-react` is in `dependencies` and peer-depends on vite, so vite/esbuild are reachable from production and carry no `dev` flag; they ARE in the 72 audited packages (the same configuration flagged them before the upgrade). Raw: `docs/evidence/npm-audit-4.2k-raw.txt`. Quirk: a build plugin sits in `dependencies`; not changed.

## Google Fonts request (investigated)
Source: line 1 of `src/style.css` (`@import url('https://fonts.googleapis.com/...DM Sans, Manrope')`). Under the real production CSP (`vercel.json`: `style-src 'self' 'unsafe-inline'`, `font-src 'self' data:`) Chromium attempts the request and BLOCKS it (CSP violation recorded, `docs/evidence/csp-fonts-check-4.2k.py`); the fonts never loaded and the UI used generic `sans-serif`. No app data is sent (a stylesheet GET reveals IP/UA/origin Referer to Google only if CSP did not block). Not needed for rendering. Fix: `@import` removed; font stacks now system fonts; test `phase-42k-no-external-requests`; QA now FAILS on any external request (result: none).

## Workbook export
Unchanged since 4.2j: write-only, no parser, reading disabled, tests pass (8 writer tests). Compatibility verified with old SheetJS reader, openpyxl, LibreOffice. Microsoft Excel: NOT TESTED.

## Verification (clean `npm ci`, 0 vulnerabilities)
npm test 849/849 (MOCKED/EMULATED); build PASS; production-bundle storage QA 221/221 at 1280x900, 800x1280, 390x844 (emulated Turso, 0 external requests); agent-form focus 9/9 with negative control failing as expected. Live Turso: BLOCKED / NOT TESTED (`npm run live:turso` -> "NOT RUN", no env). Object storage: NOT TESTED, none selected, fail-closed verified by execution.

## Closure checklist (documented gate: ledger "4.2 acceptance gate" + handoff open items; nothing invented)
| Criterion | Status |
|---|---|
| Production build | MET |
| Complete automated tests | MET (849/849, mocked) |
| Production-bundle browser QA, 3 viewports | MET (emulated Turso) |
| Storage/import recovery | MET |
| C2 / C3 exhaustive review | MET (6 defects fixed; limitations documented) |
| Security audit incl. dev dependencies | MET |
| Fail-closed object backend | MET |
| Live Turso | NOT MET — requires owner-authorized environment |
| Live object-store integration | The ledger gate lumps "live Turso/object store BLOCKED"; no text makes a live provider mandatory beyond fail-closed. Treated as NOT mandatory ONLY IF the owner confirms; otherwise a blocker |
**Outcome: PHASE 4.2 PARTIAL** (live Turso).

## Owner actions
1. Run live Turso (below). 2. Confirm fail-closed object storage is acceptable for closing 4.2. 3. Decide on a stable owner identity (see C2 finding) before relying on backup/restore across logins.

### Safe owner-run live Turso procedure
Use a disposable Turso database. In your own shell (never in chat): `export TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... LIVE_TURSO_CONFIRM=I_UNDERSTAND`, then `npm run live:turso`; keep the printed result and send only that output (it must not contain credentials).

## Next single priority
Owner runs `npm run live:turso`; then close Phase 4.2 (or record the owner's decisions above).
