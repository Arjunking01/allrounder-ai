# Mission Control (Phase 3.9G) — 2026-12-06
Two layers, deliberately separate:
1. **Local missions** (`src/lib/missions.js`, browser storage `allrounder-ai-v1`): checklist tracking on THIS device. `executedByCore:false`. Unchanged; can be copied to the server (originals are never modified or deleted).
2. **Server missions** (`api/missions.js`, `api/_lib/mission-store.js`, `src/lib/agents/mission-machine.js`): durable (as durable as the storage adapter), session-owned, linked to independent CORE tasks (`task:<id>`). Execution itself still happens only through `/api/core-task` + `/api/core-action`; missions never run tools.

## States and legal transitions
draft→planned|cancelled · planned→draft|awaiting_approval|queued|cancelled · awaiting_approval→planned|queued|needs_attention|cancelled · queued→running|paused|waiting_for_external_service|cancelled · running→verifying|paused|waiting_for_external_service|failed|needs_attention|queued|cancelled · verifying→completed|running|failed|needs_attention|cancelled · paused→queued|cancelled · waiting_for_external_service→queued|failed|needs_attention|cancelled · needs_attention→planned|queued|failed|cancelled · failed→planned|queued(retry ≤3)|cancelled · completed, cancelled: terminal.
Task↔mission mapping (`taskStateEffect`): task completed→"verified candidate" (never auto-completes the mission); failed→failed; blocked/cancelled/requires_user_input→needs_attention; running/verifying/unknown→ambiguous.

## Guards
- `completed` requires every linked CORE task to be `completed` with no failed verification (`verification.kind = core_verified`); with no linked task only an explicit user attestation is accepted and stored as `user_attested` (displayed as NOT verified). The frontend cannot bypass this: the check is server-side.
- Linked tasks must belong to the same session. Terminal missions cannot be changed. Retries bounded (3). Running requires a lease (90 s, `heartbeat`).
- Mission input is secret-redacted before persistence.

## Recovery (`POST {action:'recover'}`)
Reconciles only; never executes. Expired-lease running missions: linked task running/unknown → `needs_attention` (a side effect may have happened; not repeated); failed → failed; all completed → `verifying`; nothing started → `queued`. Idempotent.

## Storage honesty
Banner shows adapter durability/scope: MemoryAdapter = lost on restart; FileAdapter = durable on one host only; global durability needs a shared store (NOT IMPLEMENTED). Export JSON always available.

## Status
Backend + API: IMPLEMENTED, PASS (mocked execution, real FileAdapter persistence test). UI (`src/BackendMissions.jsx`, thin shell over unit-tested `src/lib/mission-client.js`): IMPLEMENTED — NOT TESTED (no JSX build/browser available here). Not implemented: automatic start of a CORE task from a mission step, approval cards inside missions, mission-level model/routing history UI, notifications.

## C.1 audit (2026-12-06) — corrections to the 3.9G guard
- **Evidence contract** (`evaluateEvidence`, audited against `verifyResults()` statuses PASS | FAIL | CONFLICT | NOT TESTED | IMPLEMENTED, NOT VERIFIED): FAIL/CONFLICT block completion. All-PASS → `core_verified`. Empty verification, NOT TESTED, or IMPLEMENTED, NOT VERIFIED (e.g. proposal-only coding) → `core_unverified`: allowed only with `acknowledgeUnverified:true`, recorded with the list of unverified items, shown as "NOT independently verified". Enforced server-side.
- **Recovery** is exhaustive over the 10 CORE task states plus unknown/missing tasks: awaiting_approval → mission awaiting_approval (nothing run); requires_user_input/blocked/cancelled → needs_attention; running/verifying/unknown/missing → needs_attention (possible side effect, not repeated); completed → verifying; failed → failed; created/planned/none → queued. Added legal transition running→awaiting_approval.
- **Execution boundary** (interface, no second engine): Mission → ordered steps → each step binds to AT MOST ONE CORE task (`bind_step`, idempotent; a task can belong to only one step; paused/terminal missions refuse). CORE tasks keep their own approvals, verification and audit; the mission only links and gates completion on their evidence. Still NOT implemented: the mission automatically creating the CORE task for a step.
- **UI**: prompt()/confirm() remain in `BackendMissions.jsx` (replacing them blind, without a JSX build, was judged riskier than keeping them). React render tests: NOT TESTED (React/JSX parser absent in this sandbox).


## Phase 3.9K — workspace panel
Each server mission card has an "Open workspace" panel (src/MissionWorkspace.jsx): upload ZIP (≤3 MB) → inspect/store → working copy → plan (scope) → explicit approval → scoped edits → independent review → release ZIP + manifest → download; cleanup needs an in-page confirmation. Completion confirmations are in-page dialogs (no window.confirm). Evidence labels: review PASS is *review evidence only* while project tests are BLOCKED (no sandbox). See FILE-WORKSPACE.md.


## 3.9K.1–3 update
Workspace panel adds: "Create plan from CORE result", "Ask CORE to review" (reviewer task bound to current files), human review labelled not independent, edit-batch Verify/Revert, and displays the proposer, scope, files to modify/create and "delete: none (never inferred)". Browser QA report: qa/real/last-run-workspace.txt (120/120, emulated viewports).
