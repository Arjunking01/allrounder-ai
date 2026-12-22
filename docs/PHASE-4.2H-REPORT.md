# Phase 4.2h — C1 reliability review, environment re-verification (2026-12-11)

**Phase 4.2 status: PARTIAL — NOT CLOSED.** Phase 4.3 must not begin.

## Source identity
- Historical Phase 4.2g baseline: Checkpoint (10) (historical reports are unchanged).
- Supplied baseline for this session: Checkpoint (11), re-uploaded as "(12)". 4,173,632 bytes, SHA-256 `451d1c5c43605fc580bc57aa13da9083d14a5295be5c008c41ed646b93f50238`, ZIP integrity PASS, manifest 362/362 PASS (static inspection / local check).

## Environment (this session)
Node v22.23.5, npm 10.9.9, Linux x86_64. registry.npmjs.org reachable (HTTP 200, 2026-12-11 06:39 UTC) — the earlier network blockage did not recur.

## Results (evidence category in brackets)
| Gate | Result |
|---|---|
| `npm ci` (live registry) | PASS — 77 packages |
| `npm test` baseline (unchanged source) | PASS 814/814 (local, mocked/emulated tests) |
| `npm test` after this session's changes | PASS 825/825 (local) |
| `npm run build` (Vite 5, React 18) | PASS — dist built, chunk-size warning only |
| `npm audit` | FAIL — 3 vulnerabilities (1 moderate, 2 high): `xlsx` (prototype pollution, ReDoS; **no fix available** upstream), `esbuild`/`vite` dev-server advisory (fix = breaking Vite upgrade, not applied) |
| Production-bundle storage QA, 3 viewports, **emulated Turso** (not live) | FAIL — 142/159 PASS, 17 FAIL (see below) |
| Live Turso / object storage | NOT TESTED (owner-run; no provider selected) |

### Storage QA failures (raw: `docs/evidence/qa-storage-4.2h-production-bundle-emulated-turso-raw.txt`)
Triaged, not all resolved:
- **Harness defect (fixed in `qa/real/qa-storage.py`, NOT re-run):** "malformed journal id" used `not-a-journal`, which is a syntactically valid id, so the server correctly returned 404 `journal_not_found`. Input changed to `../not-a-journal`. 3 of the 17 failures. The fix is unverified until QA is re-run.
- **Keyboard focus indicator (3 viewports) — UNRESOLVED, probable real a11y defect:** the agent-form goal input ("What should the agent do?") shows no visible focus ring. Outside the storage panel; not fixed this session.
- **Remaining 11 (import tampered-checksum / owner-mismatch / conflict-preview, lost-response recovery UI text and replay count, conflict rollback, and two scenario timeouts on "Reconcile journal" being disabled at 800×1280 and 390×844): NOT TRIAGED.** They may be harness text-matching, shared-server state across viewport runs, or real UI defects. Not claimed either way.

## C1-A — 20-mission truncation: CONFIRMED defect, FIXED
Root cause: `handleEngineStorageFailure` processed `ids.slice(0, 20)` and computed `persisted` from the processed subset only, so with >20 active linked missions the response said `persisted:true` while the rest were untouched and unmentioned. (Only the task-id lookup path can exceed one id; ids come from `ms.list`, so duplicates cannot occur, and are now also de-duplicated defensively.)
Decision: the cap is a deliberate bound on writes against a storage service that is already failing, so it is **kept** (`MAX_PAUSE_BATCH = 20`), not removed. Response (fields live under `body.pause`, backward compatible — existing fields unchanged): added `totalLinked`, `processed`, `omitted`, `truncated`, `omittedMissionIds`, `truncationNote`. `persisted` is now true only when **every** linked mission was saved. A repeat attempt sees already-paused missions as non-active and processes the remainder. Also added `lookupMayBeIncomplete` when the 200-mission lookup cap is reached (older active missions could otherwise be missed silently).
Related, NOT changed: `MissionStore.list` reads at most 500 adapter rows across all owners before owner filtering — a pre-existing scale limit; documented in KNOWN_LIMITATIONS.

## C1-B — no independent read-back: NO DEFECT, no code change
CAS acknowledgement is the adapter's persistence contract: Turso `compareAndSet` is a single conditional `UPDATE … WHERE version=?` acknowledged only when exactly one row is affected; FileAdapter writes under a lock and returns ok after the write. A read-back would add a failing call against a possibly quota-blocked database and could observe a stale replica, without adding evidence beyond the acknowledgement. Unlike import recovery's `verifyJournalStatus` (which verifies a multi-record, non-atomic process and reports `null` when it cannot re-read), the pause is one atomic CAS. Behaviour verified by tests: lost response (applied, ack lost) → `persisted:false` (conservative) then idempotent `alreadyWaiting` on retry; stale CAS rejected and `mutate` re-reads; failed CAS leaves the record unchanged.

## Tests added (`test/phase-42h-engine-guard-batch.test.js`, 11 tests, all MOCKED)
Exact 20 / 21 boundary, retry of remainder, partial failure, truncation + failure, owner isolation, explicit-id and no-link paths, lookup cap, lost response, stale/concurrent CAS, failed write. Against the old code the new response fields do not exist and the 21-mission case returned `persisted:true`.

## C2/C3/C4 broader review
NOT COMPLETED this session. No new defects were investigated beyond the items above; the existing 4.2c–4.2g tests still pass (825/825).

## Next actions
1. Triage the 11 untriaged QA failures; fix the focus-ring defect; re-run `npm run build`, then start `QA_STORE=turso-emulated QA_PORT=4179 node qa/real/server.mjs` and `node qa/real/server.mjs` (port 4178) and `python3 qa/real/qa-storage.py` until 159/159.
2. Decide on the `xlsx` advisory (owner decision: replace library or accept risk with the existing upload size/structure guards) and the Vite 5→8 upgrade.
3. Owner-run live Turso check: `npm run live:turso` (disposable prefix only).
4. Complete the C2/C3/C4 review.
