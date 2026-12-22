> **Current status (2026-12-16): PARTIAL checkpoint, Phase 4.2o.** Phase 4.2 is **NOT closed** (live Turso check has not been run; object storage is deliberately unselected and fails closed). Phase 4.3 has **not** started. The single current source of truth is `docs/CONTINUATION-HANDOFF-CURRENT.md`; the latest report is `docs/PHASE-4.2O-REPORT.md`. Older phase reports are kept as history only.

# ALLROUNDER AI — Personal AI Operating System

A private, password-gated personal AI workspace built around **CORE**, a central orchestrator that plans tasks, routes them to specialist agents, runs bounded tools only after explicit approval, and verifies results deterministically.
ALLROUNDER AI is a **separate project** from ALLROUNDER HELPER and artistic.Aura. They are not merged: no shared code, credentials, deployments or user data. (The in-app workspace labels with those names are plain chat workspaces, not integrations.)


## Current capabilities
- **CORE tasks** (`/api/core-task`, `/api/core-action`): plan → (optional) approval → run → verify. Task history, approval cards with expiry, approve / reject / cancel.
- **Routing**: *Smart auto* (live provider/model discovery, bounded attempts, unverified models labelled, no stale models after an explicit empty/invalid live result) and *Manual* (exact provider+model, validated before the task is created, never substituted, never retried elsewhere, the route actually used is shown).
- **Workspace inspector** (owner-configured `WORKSPACE_ROOTS`): read-only — list, read one text file, literal search. No writes, deletes, shell, network or uploads. Every use needs a single-use approval bound to the exact arguments and the session.
- **Chat** with attachments (text/CSV; see workbook restriction) and local Mission Control / tool lab.

## Agents (status is exact)
| Agent | Status |
|---|---|
| CORE, Planning, Research, Coding, Debugging, Verification, Security Guardian | **Implemented**, callable through CORE |
| Knowledge & Memory, Maintenance, Device & Tool Operator | **Not implemented** (no placeholders) |
| Data & Excel | **Blocked** until a patched SheetJS is verified |

Research is **model-based only**: no web search, no retrieved sources. Agent output is never treated as proof that an action succeeded; tool results and deterministic checks decide.

## Sessions and authentication (changed in 3.5)
- HMAC-signed HttpOnly cookie, 7-day expiry, per-login session id.
- **Fail closed**: if the revocation store cannot be queried, protected endpoints return HTTP 503 `session_verification_unavailable` (retryable). Nothing runs, no task is created, no approval is consumed. This is *not* reported as a wrong password or expired session, and the browser keeps the user signed in and keeps their typed text.
- Login with a presented session whose revocation cannot be recorded → 503, no new cookie, no claimed rotation.
- Logout always clears the cookie and reports `cookieCleared`, `revocationRecorded` and the real `revocation` scope (`process-local`, `same-host`, `unavailable`, `none`). It never claims global invalidation.
- **Limit**: with the default (memory) adapter, revocation is process-local; on Vercel a copied cookie may remain valid on other instances until expiry. Fail-closed does not create cross-instance revocation.
- Login failure delay is friction only, not a global rate limit.

## Storage
| Adapter | Guarantee |
|---|---|
| MemoryAdapter (default) | Process-local, non-durable |
| FileAdapter (`TASK_STORE_DIR`) | Durable on one supported local host; same-host coordination only. NFS/SMB and multi-host sharing unsupported. Directory fsync is best-effort; absolute power-loss durability is **not** claimed |
| `TASK_STORE=turso` (**primary shared database, owner decision 2026-12-09**) | Durable + shared across instances; atomic create/compare-and-set via single conditional SQL statements. **IMPLEMENTED, verified against a MOCKED backend only (local SQLite behind a Hrana-compatible stub); live Turso NOT TESTED; nothing provisioned.** Fails closed (no memory fallback); quota exhaustion is reported, not retried |
| `TASK_STORE=upstash` | Optional/legacy shared adapter (hardened, MOCKED tests). Kept until Turso is verified live |

Status, export/import (preview, confirm, journaled, rollback) are in the Mission area -> Storage. Env var names: docs/ENVIRONMENT-VARIABLES-4.2.md.

## Workbook (.xlsx) restriction
`xlsx@0.18.5` carries known advisories (CVE-2023-30533, CVE-2024-22363). **Workbook import, XLSX attachment reading and Data & Excel parsing stay disabled** until official SheetJS CE ≥ 0.20.2 is obtained and verified. Workbook *export* remains.

## Verification status (Phase 3.5)
- Automated tests: `npm test` (Node test runner) — see `PHASE-3.5-RELEASE-REPORT.md` for the exact count and results.
- `npm ci` and `npm run build` (Vite) were run for real in the Phase 3.5 environment. Re-run them on your machine before deploying.
- Real-bundle browser QA (Chromium, 1024×768 / 800×1280 / 360×740): `qa/real/` — see `qa/real/README.md` for the one-command, configurable run (reports BLOCKED, never PASS, if Playwright/Chromium/bundle are missing). **Phase 3.6: the real browser run was BLOCKED in the authoring environment (no registry access, no Vite build); it must be re-run.** **Physical Android tablet: NOT TESTED.**
- Live upstream inference: **NOT TESTED** (no server credentials in the test environment).
- Production was not touched.

## Setup
1. Copy `.env.example` into your host's environment settings (never commit real values). Required: `APP_PASSWORD`, `SESSION_SECRET` (32+ random chars). Add at least one OpenAI-compatible gateway you are authorised to use.
2. Optional: `WORKSPACE_ROOTS="id=/abs/path"`, `TASK_STORE_DIR` for the file adapter.
3. `npm ci && npm test && npm run build`; `npm run dev` for local development.
Deploy only to a Preview you control until you have reviewed this release; Production changes are the owner's decision.

## Tablet / phone
Touch targets are ≥ 44 px on touch and ≤ 1100 px viewports; responsive layouts are checked in an emulated browser only.

## Documents
`SECURITY.md`, `PHASE-3.5-RELEASE-REPORT.md`, `PHASE-3.5-CONTINUATION-HANDOFF.md`, `PHASE-3.5-CHANGELOG.md`, `docs/CORE-API.md`, earlier `PHASE-*` reports.
- Phase 3.7: see PHASE-3.7-RELEASE-REPORT.md (verification status, tool registry truth, SheetJS still BLOCKED).
- Phase 3.8: all 11 agents implemented (see docs/PHASE-3.8-AGENT-MATRIX.md); Google Sheets = implemented, NOT live-tested (docs/GOOGLE-SHEETS-SETUP.md); storage limits in docs/PHASE-3.8-STORAGE-ADR.md.


## Phase 3.9J addendum (Phase D file pipeline)
Mission file pipeline implemented: secure per-mission artifact storage (local host only, NOT globally durable), isolated working copy, verified release ZIP + checksum manifest, text/JSON/CSV handlers. See docs/FILE-WORKSPACE.md and docs/PHASE-3.9-PROGRESS-LEDGER.md. Not complete: project test sandbox, CORE-driven edits, UI, PDF/Word/image handlers, Phases E–H.


## Phase 3.9K addendum
Mission workspace UI and change control added (plan → approval → scoped edits → independent review → verified release ZIP). Build PASS; browser QA, live CORE/provider tests, project test execution (no sandbox) and durable storage are NOT done. See docs/PHASE-3.9-PROGRESS-LEDGER.md.


## Phase 3.9K.1–3 addendum
Trusted-identity change control, bound reviews, journaled edits and the CORE→plan bridge are implemented; real-browser QA (emulated viewports) passed 120/120. Still NOT done: CORE-driven edits, live provider verification, project test execution (no sandbox), durable shared storage, PDF/DOCX/image handlers, Phases E–H.


