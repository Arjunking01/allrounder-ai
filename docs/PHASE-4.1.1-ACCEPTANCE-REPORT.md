# Phase 4.1.1 Acceptance Report (2026-12-08)

Baseline: ALLROUNDER-AI-CONTINUATION-CHECKPOINT.zip, SHA-256 9c458b6fda619868b0220047b089296f49fe760cc8ab0aa0263ae455638003a3, 700,529 bytes, 286 entries = 272 files + 14 directories. Size/hash/entries/`unzip -t`/manifest (0 mismatches) re-verified before editing. No `.env`, no `node_modules`.
Environment: Node v22.23.5, npm 10.9.9, react 18.3.1, vite 5.4.21, pdfjs-dist 4.10.38 (pinned), xlsx 0.18.5 (parsing stays disabled).

## Evidence categories (never mix)
| Category | What ran | Result |
|---|---|---|
| Local unit/integration (node --test, MemoryAdapter + mocked provider) | clean `npm ci` of the pristine baseline | 636/636 PASS (independently reproduced); after this session's changes 635/635 PASS |
| Production build | `npm run build` | PASS (also on pristine baseline) |
| Component-level browser (real Chromium, FAKE in-page api) | qa/real/qa-runpanel.mjs | 42/42 (from previous checkpoint; RunPanel unchanged this session) |
| **Full-stack browser, MOCK provider** (real Vite bundle + real api handlers + controlled mock model) | qa/real/qa-fullstack.py | **154/154 PASS** at 1280x900, 800x1280, 390x844 (+ 4 failure/recovery scenarios) — qa/real/last-run-fullstack.json, 12 screenshots |
| Earlier full-bundle suite re-run after the 4.1.1 UI edits | qa/real/qa.mjs | 36/36 PASS |
| Mission workspace browser suite | qa/real/qa-workspace.py | 171 PASS / 0 FAIL |
| LIVE provider (FreeLLMAPI), live Upstash, sandbox, physical Android tablet | — | NOT TESTED / BLOCKED (no endpoint, credentials or approvals) |

Browser: @sparticuz/chromium 131 binary (Playwright's own browser download is blocked here). Google Fonts @import cannot load offline (ignored; environmental).

## What the full-stack suite covers (all against persisted server state; UI text must equal server state)
create mission -> upload -> working copy -> plan approval -> create run (+mission link) -> generate plan (2 subtasks, dependency) -> duplicate concurrent step executes once (200+409) -> reload keeps progress -> pause/resume -> cancel dialog (keyboard, focus-visible, Escape, Tab trap, confirm/keep, persisted cancel, no further model calls) -> run all steps -> deterministic checks -> independent reviewer identity (label verified against real author/reviewer models) -> call ledger + usage + BLOCKED-tests warning -> ready_for_approval emitted once and no completed yet -> apply disabled until checkbox; server refuses apply without confirm; denial leaves files unchanged -> apply through change control -> exact file contents verified -> completed notification exactly once with "tests not run" -> release ZIP packaged, downloaded, SHA-256 + integrity + contents verified, manifest artifact, release_ready notification, UI download -> unread count / mark read -> ownership (other session 404, unauthenticated 401) -> no console errors.
Failure scenarios: provider outage -> waiting_external_service (persisted, single notification, Resume, bounded) and recovery; worker returns invalid JSON; worker writes out of scope (package.json never touched); reviewer FAIL; each ends needs_attention with bounded attempts, NO completed/ready notification, apply refused. Link-failure injection: persistent warning, failed repair keeps warning, repair after recovery links, reconcile idempotent, mission completion untouched.

## Defects found by this QA and fixed
1. **Duplicate "completed"/"blocked" notifications** (regression I introduced in the previous checkpoint: the orchestrator already emitted them). Removed my duplicate emitter. Verified: exactly one completed.
2. **Provider outage consumed planning attempts**: two outages during planning permanently stranded a run ("Planning failed twice"). Outages now refund the attempt (still bounded by providerWaits; invalid plans still bounded at 2). Regression tests added to test/phase-f1-orchestrator.test.js.
3. Mobile run-table overflow (fixed previous session; re-verified at 390px).

## NOT covered / honest gaps
- Backend restart/recovery against a persistent store: NOT TESTED (QA server uses the in-memory adapter; nothing persistent exists to restart against until Phase 4.2).
- Mock model output only. No claim about real model quality, live gateway auth or inference.
- Notifications = server records + in-app only; no push; Android background delivery NOT implemented/tested. Physical Android tablet: NOT TESTED.
- `npm audit`: 3 vulnerabilities unresolved (esbuild/vite dev-server; xlsx no fix; XLSX parsing remains disabled).
