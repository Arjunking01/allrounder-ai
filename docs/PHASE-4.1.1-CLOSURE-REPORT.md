> **HISTORICAL / SUPERSEDED (2026-12-08):** replaced by docs/PHASE-4.1.1-ACCEPTANCE-REPORT.md and docs/CONTINUATION-HANDOFF-CURRENT.md. In particular, the "lifecycleNotice" notifier described here was REMOVED (it duplicated orchestrator notifications).

# Phase 4.1.1 Closure Report + Phase Ledger (2026-12-08)

Baseline: ALLROUNDER-AI-PHASE4_1_1-CHECKPOINT.zip, SHA-256 6c767096a975194cd9bed12d5c40be5d649428821f6951e771ed7ca3f1b78a45 (verified before edits).
Environment: Node v22.23.5, npm 10.9.9, pdfjs-dist@4.10.38 (pinned). Dependencies unchanged (package-lock.json byte-identical; only an `npm run qa:real:runpanel` script was added to package.json).

## Completed in this increment
| Item | Result | Evidence category |
|---|---|---|
| linkWarning shown in UI (role=alert banner, persists until repaired) + "Repair link" button calling run_reconcile; failed repair keeps the warning | DONE | real Chromium, FAKE api |
| window.confirm removed; accessible ConfirmDialog (alertdialog, aria-modal, focus in/trapped/returned, Escape, 44px targets, safe default "Keep run") | DONE | real Chromium, FAKE api |
| Mobile overflow defect (fieldset min-content stretching plan table to 610px at 390px) | FIXED | real Chromium |
| Notifications: `completed` emitted only when run.state==='completed' AND the change batch is fully applied; text states verification level and that project tests are NOT run; `blocked` emitted on needs_attention; ready_for_approval stays orchestrator-owned (no duplicate) | DONE | node tests, memory adapter |
| Notification dedupe, history, unread, mark-read, ownership isolation | TESTED | node tests, memory adapter |

## Test results (actual runs)
- `npm test`: **636/636 pass** (627 baseline + 5 linkage + 4 notification).
- `npm run build`: OK.
- Existing real-bundle QA (`qa/real/qa.mjs`, mock provider, real api handlers) at 1280/800/360-wide: 36/36 (run before this increment's UI edits; the full-stack harness was not re-run after them).
- New `qa/real/qa-runpanel.mjs`: **42/42** at 1280x900, 800x1280, 390x844 (output: qa/real/last-run-runpanel.txt). This is a COMPONENT-LEVEL test with an in-page fake API. It is NOT a full-stack run (no real server, no real mission/plan/run, no model).
- Browser used: @sparticuz/chromium 131 binary (Playwright's own download is blocked by the sandbox network). Google Fonts @import cannot load offline; ignored by the test and noted in code.
- `npm audit`: still 3 vulnerabilities (esbuild/vite dev-only; xlsx no fix). NOT resolved.

## NOT done / NOT tested
- Full-stack browser flow (create run -> plan -> step -> approve -> apply -> release ZIP -> download) against the real api with a mock provider: NOT DONE.
- Backend-restart/partial-failure recovery of linkage against a persistent store: NOT TESTED (unit-level only).
- Notifications are server records + in-app/Notification API only. No push; Android background delivery NOT implemented/tested.
- Phase 4.2 (live Upstash, object storage), 4.3 sandbox (project tests/builds remain BLOCKED), 4.4, E, F3, F4, G (PWA), H: NOT STARTED.
- The persistent project brief (ALLROUNDER-AI-PERSISTENT-PROJECT-BRIEF-2026-12-05.md) has still not been supplied in this conversation.
- No FreeLLMAPI live/auth/inference test; no shared-store live test; nothing deployed.

## Phase ledger
A PARTIAL (live untested) · B DONE (offline) · C DONE · D DONE · 4.0 DONE · 4.1 DONE · 4.1.1 A,D(server),E,C(dialog/overflow) DONE; B full-stack QA PARTIAL · 4.2 NOT STARTED · 4.3 NOT STARTED (BLOCKED) · 4.4 NOT STARTED · E PARTIAL (prototype) · F3 NOT STARTED · F4 NOT STARTED · G PARTIAL (records + in-app) · H NOT STARTED.

## Continuation point
1. Extend qa/real server fixture so qa/real can drive the real RunPanel end to end (mock provider returns plan/worker/review JSON).
2. Phase 4.2: per-adapter capability reporting, Upstash failure/timeout tests, object-store adapter behind ArtifactStore (explicit config only).
3. Phase 4.3 adapter contract + UI with execution BLOCKED; then 4.4 workflow on top of existing CORE/RunStore/ChangeControl.

## Rollback
Revert to ALLROUNDER-AI-PHASE4_1_1-CHECKPOINT.zip (verified). Files changed since: api/_lib/run-runtime.js, api/_lib/policy.js, src/RunPanel.jsx, src/ConfirmDialog.jsx (new), src/style.css, src/lib/run-client.js, package.json (script only), qa/real/harness/*, qa/real/qa-runpanel.mjs, tests, docs.
