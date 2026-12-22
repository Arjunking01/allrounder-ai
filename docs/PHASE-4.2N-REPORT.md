> **Superseded (4.2o):** the acceptance matrix and QA results are re-verified and superseded by `docs/PHASE-4.2O-REPORT.md` (kept here as history).

# Phase 4.2n report — Checkpoint 18 audit, uncertain-outcome fixes, FIRST real-browser QA (PARTIAL)

**Phase 4.2 remains PARTIAL — NOT CLOSED.** Phase 4.3 has not started. Live Turso: **BLOCKED / NOT TESTED**. Object storage: **BLOCKED (owner decision)**; `ARTIFACT_BACKEND=object` still fails closed. Owner identity: unchanged (session-based).

## 1. Provenance (observed)
- Starting checkpoint: `ALLROUNDER-AI-CONTINUATION-CHECKPOINT-18-PHASE-4_2M-PARTIAL.zip`, **8,634,133 bytes**, SHA-256 `c3cd1c082f6a53e3f155932a61c080e21b5b5411be988719bdc7d52d1a2bf272` — hash matched, ZIP integrity PASS, manifest 451/451, no Git metadata. The original was copied aside untouched; work happened in a separate extraction.
- Reproduced before any change: clean `npm ci` → `npm test` **926/926**; `npm run build` PASS (bundle hash `index-CG5rTn_U.js`, identical to the previous session → reproducible build).

## 2. Audit of Checkpoint 18 against its own report
| Claim | Verified by reading code / tests | Result |
|---|---|---|
| Preview and apply enforce the same boundary | both call the same `validate()` → `classifyRecords`; excluded keys are inside the signed snapshot | confirmed |
| Client `expectedConflicts` not trusted | `importMetadata` ignores it (server-issued preview token only) | confirmed |
| Releases cannot double-decrement | ledger entries keyed by `blobId`; 14 barrier tests + mutation checks | confirmed |
| Reconcile cannot erase a reservation | merge-only CAS; reap needs dead row **and** age ≥ TTL | confirmed |
| Stale worker cannot publish | fenced CAS on the claim is the commit point | confirmed |
| Failed op cannot fail another worker's claim | `#failClaim` is fenced by blobId+fencing | confirmed |
| Quota fails safely on uncertain outcomes | **NOT fully true — two gaps found (below)** | **fixed** |

## 3. Defects found and fixed this session (each with a failing-first test)
1. **Undercount after a lost response on the metadata ROW commit** (`#putLocal`). If `putIfAbsent(blob row)` was applied but the response was lost, the outer handler treated the error as definitive and released the reservation, leaving a LIVE row with no ledger entry (unsafe direction). Fix: when the row may exist, the error is marked `uncertain`, the reservation is kept, a retry collapses onto the row. Test: `phase-42n-artifact-adapter-faults.test.js` #1 (failed before the fix, passes after).
2. **Delayed settlement after a lost response on the remove TOMBSTONE.** The retry returned `false` without settling the dead row's reservation (overcount until reconcile). Fix: if (and only if) the raw row exists, belongs to the owner and is `deleted`, release its reservation by `blobId` (idempotent); an unknown id or a live upload is never touched. Test #6.
3. **QA/test fixtures were not real record shapes.** The 4.2m notification validator (correctly) rejects `{owner,id,title}` records that no real writer produces; the browser-QA harness (`qa-storage.py`, `storage-qa-support.mjs`, `storage-smoke/server.mjs`) built exactly those, so import/recovery/a11y browser checks failed 12/104 on first execution. The **validator was kept**; the **fixtures were made realistic** (event/at/readAt/severity/body; bulk ids now match their keys; the `VALUE-MUST-NEVER-LEAK` canary is preserved).
4. **Live-check script did not exercise ArtifactStore.** `qa/live/turso-live-check.mjs` now also runs 4 ArtifactStore checks (6×40 B from 2 instances vs 100 B → exactly 2; 6 identical → 1 row; taken-over stale worker cannot publish; reconcile-after-scan keeps a concurrent reservation) against whatever adapter it is given — the real Turso when the owner runs it. Scoped to the run's key prefix + a temp dir; barriers are raced against worker completion so a failing database cannot hang the script. Verified here ONLY against the emulator (`phase-42g-live-check-script.test.js`, 14 checks; the old pin of 10 was raised to 14).

Passing (unchanged) on the audit: other uncertain-outcome cases — lost response on fence commit, ledger admission, release; definitive row-commit failure (6 tests total in the new file).

## 4. Browser QA — FIRST REAL EXECUTION (observed)
**Environment:** Chromium 158.0.8127.0 (bundled via the npm package `@sparticuz/chromium`, installed in a scratch directory OUTSIDE the project; the Playwright CDN is unreachable here, npm is not), Playwright for Python/Node (scratch install), the REAL Vite production bundle (`dist/`) and REAL `api/` handlers on loopback; only the upstream AI provider is mocked; storage QA uses the emulated Turso (SQLite/Hrana emulator) — **NOT live Turso**. Emulated viewports only; **no physical Android tablet**. Two harness shims lived outside the project (container launch flags; an ESM resolution symlink in the un-shipped `node_modules`).
| Suite | Result |
|---|---|
| `qa-storage.py` (1280×900, 800×1280, 390×844) | **242/242** (first execution with unrealistic fixtures: 92/104 — see §3.3; after fixtures: 221/221; after adding the new excluded-records scenario: 242/242) |
| new `excluded` scenario (7 checks × 3 viewports) | PASS: preview names each reason in plain words; stale "only grants" text gone; excluded task/idem/run are absent from the store after apply |
| `qa-focus-agent-form.py` | 9/9 |
| `qa-fullstack.py` | 154/154 |
| `qa-workspace.py` | 171/171 |
| `qa.mjs` (real bundle) | 36/36 |
| `qa-extended.mjs` | 100/100 |
| `qa-runpanel.mjs` (component-level, FAKE api) | 42/42 |
Storage QA covers status/backend mode, export, import preview/confirm, interrupted import + recovery, rollback, conflicts + overwrite approval, ownership, invalid/tampered/expired states, excluded records, keyboard/focus (a11y), error states, secret redaction, overflow, and console/network errors (global checks: no credential leaked, no unintended external request, no uncaught page error). Logs: `qa/real/last-run-*.json`, `qa/real/screenshots/`.

## 5. Tests / build / audits (observed on the final tree)
| Check | Result |
|---|---|
| `npm ci` (clean extraction of Checkpoint 18) | PASS |
| `npm test` | **932/932** (Checkpoint 18: 926; +6 fault tests; nothing removed; MemoryAdapter / FileAdapter / FaultAdapter / emulated Turso / mocked object provider — no live service) |
| `npm run build` | PASS (same bundle hash as Checkpoint 18) |
| `npm audit` / `npm audit --include=dev` | 0 / 0 vulnerabilities |

## 6. PHASE 4.2 ACCEPTANCE MATRIX (original 4.2C gate preserved: object storage, browser QA, full build, live Turso evidence)
| Requirement | Evidence | Status | Remaining action |
|---|---|---|---|
| Import/export + recovery security | HTTP-level lifecycle/replay/tamper tests with mutation check; per-prefix policy; browser QA | **PASS** (MOCKED/EMULATED) | — |
| Prefix/domain validation vs real writers | `PHASE-4.2M-PREFIX-CLASSIFICATION.md`; fixtures now real shapes | **PASS** (MOCKED) | — |
| ArtifactStore correctness (claim/ledger/fence/reconcile, uncertain outcomes) | 14 barrier + 6 fault + 5 cross-instance tests, mutation checks | **PASS** (MOCKED: linearizable test adapter / FaultAdapter) | prove on real adapter |
| Real shared-storage adapter semantics | emulator only; extended live check (14 checks) written and emulator-verified | **NOT TESTED** (live) — **BLOCKED** | owner/guardian runs `npm run live:turso` with their own env (never in chat) |
| Production build | `npm run build` | **PASS** | — |
| npm audit (prod + dev) | 0 / 0 vulnerabilities | **PASS** | — |
| Browser QA, 3 viewports, production bundle | §4 | **PASS** (emulated Turso, mock provider, emulated viewports) | physical tablet NOT TESTED |
| Live Turso evidence | no credentials/confirmation present; script refuses without them (exit 2, nothing contacted) | **BLOCKED / NOT TESTED** | owner action |
| Object-storage decision + implementation | no provider selected; backend interface + MOCKED provider only; `object` fails closed | **BLOCKED (owner decision)** — fail-closed **IMPLEMENTED** | owner selects a free provider; then real adapter + live test |
| Owner identity | decision record only | **NOT STARTED (needs owner approval)** — not part of the original gate | owner decision |
| Documentation + release verification | this report, handoff, ledger; fresh-extraction manifest verification | **PASS** | — |
**Phase 4.2: PARTIAL.** Closing needs (a) a live Turso run passing, and (b) an owner-approved object-storage provider implemented and tested.

## 7. Maturity (assessment, not fact)
Local engineering is strong and now browser-verified end to end on the production bundle. The two things that make this a *shared multi-instance* product — a real shared metadata database and real object storage — are unproven / unselected. Treat as a well-tested single-instance product with a documented path to multi-instance.
