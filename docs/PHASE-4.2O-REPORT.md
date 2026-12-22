# Phase 4.2o report — Checkpoint 19 independent audit, real-writer guard, owner runbooks (PARTIAL)

**Phase 4.2 remains PARTIAL — NOT CLOSED. Phase 4.3 has not started.** This report supersedes the 4.2N acceptance matrix (the 4.2N report is kept as history). Live Turso: **BLOCKED / NOT TESTED**. Object storage: **BLOCKED (owner decision)**; `ARTIFACT_BACKEND=object` fails closed. Owner identity: unchanged (session-based).

## 1. Provenance (observed)
- Starting checkpoint: `ALLROUNDER-AI-CONTINUATION-CHECKPOINT-19-PHASE-4.2-PARTIAL.zip`, 8,952,271 bytes, SHA-256 `f0bf03dd630f85149b6dd7d548b7ed25d70fbd2b5d84d7ddf40d9aa4d436985b` — hash matched, ZIP integrity PASS, manifest 456/456, 0 unlisted, no Git metadata. Copied aside unchanged as the rollback baseline.
- Clean baseline from the fresh extraction (before any change): `npm ci` PASS; `npm test` **932/932**; `npm run build` PASS; `npm audit` and `npm audit --include=dev` exit 0 / "found 0 vulnerabilities".

## 2. Audit of the Checkpoint 19 claims (each verified, not assumed)
| Claim | How verified | Result |
|---|---|---|
| ArtifactStore: row-commit lost response keeps the reservation | reverted the fix in an isolated copy | test #1 (and only #1) fails; passes with the fix — **confirmed** |
| ArtifactStore: lost tombstone response settles immediately, only for a deleted row | reverted the fix | test #6 (and only #6) fails — **confirmed** |
| Fixtures now match real writers; validator still strict | NEW round-trip test using the REAL writers (below) + mutation of 5 validators | **confirmed**; weakening the notification, idempotency, unfinished-run, dangling-idempotency or mission-lease checks each fails ≥1 test |
| Live check refuses without credentials, contacts nothing | run without env: `NOT RUN … Nothing was contacted.`; CLI test (exit 2) | **confirmed** |
| Live check cannot hang on a failing DB | wrong-token test passes (barriers raced against worker completion) | **confirmed** |
| Cleanup touches only its own data | adapter prefix is `qa-live-<random>:`; after a full emulator run the WHOLE database has **0** leftover rows | **confirmed** |
| No credential in output | wrong-token test asserts the token never appears | **confirmed** |
| 14 checks | 9 adapter + 4 ArtifactStore + 1 cleanup | **confirmed** (runbook corrected: an earlier note said "10 adapter checks") |
| `libsql://` URLs | adapter rewrites to `https://` before parsing (`new URL('libsql://…').origin` would be `"null"`) | **no bug** |

## 3. Changes this session (all small; no production-code defect found)
1. **New regression guard `test/phase-42o-real-writer-roundtrip.test.js` (4 tests).** The 4.2n browser failures came from hand-made fixtures of the wrong shape. This test exports and restores records produced by the REAL writers — `NotificationStore.emit` for **every** event in `EVENTS`, `MissionStore.create`, `TaskStore.claim/finish` for every real status incl. `taskId:null`, and `Orchestrator.create` — and asserts byte-for-byte restore, plus the documented exclusions (live mission lease, live running claim, unfinished run). A validator that drifts from a writer now fails a unit test, not a browser run.
2. **QA race fixed.** `qa-workspace.py` "storage honesty banner shown" read the panel text immediately although the banner arrives after an async fetch: it failed 1 run in 3 (170/171) and passed 171/171 twice. It now waits up to 6 s for the SAME text (still fails if the banner never appears). Test-timing fix only; no product change.
3. **Docs:** `docs/OWNER-RUNBOOK-LIVE-TURSO-4.2.md` (exact, copy-pasteable, disposable-DB procedure, what is contacted/created/cleaned, what to send back); `docs/OBJECT-STORAGE-DECISION-BRIEF-4.2.md` (R2 vs B2 from the providers' own pages, dated 2026-12-16, with the unverified points called out); handoff, ledger, README, status, limitations updated.

## 4. Browser QA — REPRODUCED from a clean copy of Checkpoint 19 (observed)
Environment (unchanged from 4.2n): real Chromium 158.0.8127.0 (npm-bundled, installed OUTSIDE the project), real Vite production bundle + real `api/` handlers on loopback; AI provider MOCKED; storage QA on EMULATED Turso (NOT live); viewports are EMULATED (1280×900, 800×1280, 390×844); **no physical Android tablet**.
| Suite | Result |
|---|---|
| `qa-storage.py` | **242/242** |
| `qa-focus-agent-form.py` | 9/9 |
| `qa-fullstack.py` | 154/154 |
| `qa-workspace.py` | first run 170/171 (race, §3.2); re-runs 171/171 ×2 on the unmodified script; **171/171** after the wait fix |
| `qa-runpanel.mjs` (component-level, FAKE api) | 42/42 |
| `qa.mjs` (real bundle) | 36/36 |
| `qa-extended.mjs` | 100/100 |

## 5. Final verification (observed on the final tree) — see handoff for the archive's own numbers
| Check | Result |
|---|---|
| `npm test` | **936/936** (Checkpoint 19: 932; +4 real-writer tests; nothing removed). MemoryAdapter / FileAdapter / FaultAdapter / emulated Turso / mocked object provider — no live service |
| `npm run build` | PASS (bundle `index-CG5rTn_U.js`, identical to Checkpoints 18 and 19) |
| `npm audit` / `npm audit --include=dev` | exit 0, "found 0 vulnerabilities" / exit 0, "found 0 vulnerabilities" |
| Extracted-archive verification | recorded in the delivery message (ZIP integrity, SHA-256, manifest, tests on the extraction) |

## 6. PHASE 4.2 ACCEPTANCE MATRIX (original 4.2C gate preserved: object storage, browser QA, full build, live Turso evidence)
| Requirement | Evidence | Status | Remaining action |
|---|---|---|---|
| Import/export + recovery security | HTTP-level lifecycle/replay/tamper tests; per-prefix policy; mutation checks; real-writer round-trip; browser QA | **PASS** (MOCKED/EMULATED) | — |
| ArtifactStore correctness incl. uncertain outcomes | 14 barrier + 6 fault + 5 cross-instance tests; mutation checks | **PASS** (MOCKED: linearizable test adapter / FaultAdapter) | prove on the real adapter |
| Real shared-storage adapter semantics | 14-check live script, emulator-verified; runbook written | **NOT TESTED — BLOCKED** | owner runs `docs/OWNER-RUNBOOK-LIVE-TURSO-4.2.md` |
| Production build | `npm run build` | **PASS** | — |
| npm audit (prod + dev) | 0 / 0 | **PASS** | — |
| Browser QA, 3 viewports, production bundle | §4 | **PASS** (emulated Turso, mock provider, emulated viewports) | physical tablet NOT TESTED |
| Live Turso evidence | no credentials/confirmation in the environment | **BLOCKED / NOT TESTED** | owner action |
| Object storage | fail-closed IMPLEMENTED; decision brief written; no provider chosen | **BLOCKED (owner decision)** | owner decides (brief §"Decision needed") |
| Owner identity | decision record only | **NOT STARTED — needs approval** (not part of the original gate) | owner decision |
| Documentation + release verification | this report, handoff, ledger; fresh-extraction manifest check | **PASS** | — |
**Phase 4.2: PARTIAL.** Closing needs (a) a passing live Turso run and (b) an owner-approved object-storage provider implemented and tested.

## 7. Maturity (assessment, not fact)
A well-tested single-instance product whose multi-instance behaviour is proven only against test adapters and an emulator. Production readiness for shared deployment is unproven until the two owner actions above happen.
