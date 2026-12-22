# Phase 4.2i — Storage QA triage and resolution, audit review, C2/C3 pass (2026-12-11)

**Phase 4.2: PARTIAL.** Phase 4.3 not started.

## Starting identity
Checkpoint (13): previous-session output reused with explicit owner authorization. 8,688,335 bytes, SHA-256 `2699770c770ba236ad02f8558f868ebd7a1f1e0c4d801c26e17c49574915b758`, ZIP PASS, manifest 408/408 PASS, 4.2h files present. Not a fresh upload. Master Brief unavailable (not read).

## Environment
Node 22.23.5, npm 10.9.9, Linux, Chromium 158 via Playwright (python). Registry reachable. No Turso env vars set.

## Storage QA: every one of the 17 recorded failures (raw: `docs/evidence/qa-storage-4.2i-*`)
Final: **200/200 PASS** (production Vite bundle, React 18, 3 viewports, emulated Turso, NOT live). Run 1 (before fixes, clean servers) 147/159 showed the 3 journal-id failures were fixed by the harness change.
| Failure | Root cause | Resolution |
|---|---|---|
| Malformed journal id x3 | HARNESS: `not-a-journal` is a valid id; server correctly gave 404 | Input `../not-a-journal`; now asserts 400 `invalid_journal_id`. PASS x3 |
| Agent goal input focus ring x3 | APP defect: only a border-colour change on `:focus` | `:focus-visible` outline + halo in `src/style.css`; static regression test `test/phase-42i-focus-visible.test.js`; QA a11y check PASS at all 3 viewports |
| Tampered checksum / owner mismatch / conflict preview (6 across viewports) | HARNESS race: waited for any earlier "Cannot import"/"Preview:" text, read stale panel | Wait for the specific token (`checksum_mismatch`, `owner_mismatch`, `1 would overwrite different data`). Assertions unchanged. PASS |
| Reconcile timeouts at 800x1280 / 390x844 | HARNESS: two sequential `locator.tap()` calls; the second waits for a button that is gone after the first reconcile | `dbl_activate`: two touchscreen taps at the same point. Still asserts exactly ONE reconcile request. PASS |
| Lost-response UI text + attempts=3 | See below | PASS |
| Conflict rollback | HARNESS expectation contradicts designed semantics (see C2) | Asserts the data invariant (other writer's record untouched, "not touched" wording shown); dropped only the clause demanding a non-"rolled back" status |

### attempts=3 — resolved with evidence
Instrumented the browser (`request`/`requestfailed`) and the server counter. Result, deterministic over repeated runs: the **app sent exactly one request**; the **server counted 3** (original + 2 Chromium transport replays). So the 4.2g claim "at most one replay" was wrong, and with only 2 drops the third replay got through and the UI (correctly, truthfully) showed the stored result. No app-level retry exists (`call()` in `mission-client.js` is a single fetch; `guarded()` locks duplicate actions). Harness now drops 10 attempts, asserts app-level requests == 1 and the request failed, bounds server attempts to 1..3 (observed 3), then resets the injector. Replays are idempotent: the journal ends `rolled_back` once and a repeat reports `alreadyRolledBack`. The previous 1..2 bound was not simply widened: the invariant moved to the app-level count, which is the real safety property.

Harness lesson: my first edit accidentally deleted the Refresh/"Rolled back" steps and the injector reset; caught by diffing against the baseline, restored, and the diff now contains only intended changes.

## Dependencies / audit — NO CHANGE, OWNER DECISION NEEDED
- `xlsx@0.18.5` (high x2: prototype pollution, ReDoS) — production dependency. Workbook READING is disabled (`WORKBOOK_READING.enabled=false`, `src/lib/security-flags.js`); `main.jsx` still imports it for workbook EXPORT (`XLSX.utils.book_new`/write). Both advisories concern parsing. Patched SheetJS CE (>=0.20.2) is not published on npm; installing it means a non-npm tarball/CDN source (blocked by this sandbox's allow-list and an owner/supply-chain decision). Options: (a) keep, accepting residual risk while reading stays disabled; (b) replace the exporter with a maintained writer after review; (c) vendor patched SheetJS CE. Not chosen on the owner's behalf.
- `esbuild<=0.24.2` via `vite 5.4.21` (moderate) — dev-server only, not in the production bundle. Latest Vite 5 is 5.4.21; the audit's fix is a breaking jump (to Vite 8), not attempted: out of scope for safe verification this session.
- Result: `npm audit` FAIL, 3 advisories. Not clean.

## C1–C4
- C1-A/C1-B: preserved, tests pass (11 tests).
- C2 (interrupted-import journal/recovery/rollback; test file `phase-42f-import-recovery`, 13 tests): bounded review plus 3-viewport browser evidence. Invariants confirmed: ownership isolation, one reconcile per double activation, lost-response not claimed as success, idempotent rollback, other writer's data preserved. **Design note, not a defect:** ops left in `conflict` state (record exists with different content, outcome unprovable) are classified "not ours" and a rollback can end `rolled_back` while that record remains; no imported data remains in it. Documented in KNOWN_LIMITATIONS.
- C3 (ArtifactStore object contract; `phase-42f-artifact-store-review`, 7 tests; engine stages 12 tests): `ID` regex `[A-Za-z0-9_-]{1,64}` forbids `:` and `/` so `blob:<mission>:<blob>` keys cannot alias; object keys hash the owner and validate ids; metadata reads are owner-checked; malformed listings fail with `object_list_incomplete`; `ARTIFACT_BACKEND=object` unchanged (fail closed). No new defect. This was a targeted read, not a full line-by-line audit.
- C4 pagination: no regression observed (existing tests pass).

## Live integrations
Turso: NOT TESTED / OWNER ACTION REQUIRED (no env). Object storage: NOT TESTED; no provider selected. FreeLLMAPI: NOT TESTED.

## Files changed
`src/style.css`, `qa/real/qa-storage.py`, `test/phase-42i-focus-visible.test.js` (new), docs (`PHASE-4.2I-REPORT.md` new, handoff, README, KNOWN_LIMITATIONS, INTEGRATION-STATUS, DECISIONS, FILE-INVENTORY-4.2I), evidence files, QA screenshots/`last-run-storage.json`.

## Owner actions
1. Decide the `xlsx` path (a/b/c above).
2. Run `npm run live:turso` with your own Turso env (disposable prefix, explicit confirm).
3. Choose an object-storage provider (or keep fail-closed).
4. Decide whether the Vite 5→8 upgrade is wanted as its own phase.
