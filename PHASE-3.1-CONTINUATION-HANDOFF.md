# Phase 3.1 Release Report (release candidate, not production-certified)
Baseline: Phase 3.0 ZIP verified (178,434 bytes, SHA-256 337f056e…ba9d9, ZIP OK), 171/171 tests reproduced.
## Changed
- `api/_lib/inference.js` (new): provider routing extracted from `api/chat.js` unchanged (all prior chat tests pass); adds optional `max_tokens`.
- `api/core-task.js` (new): authenticated, validated, size-limited, idempotent CORE endpoint; cancel on disconnect; redacted output.
- `api/_lib/auth.js`: session cookie now carries a signed random `sid`; `getSessionId()`.
- `api/_lib/approval-token.js` (new): signed approvals bound to session+tool+exact args+expiry.
- `src/lib/agents/*`: UUID task ids, output-size contract, deep redaction, direct-answer path, `onTask` hook.
- `src/lib/core-client.js` + "CORE Agents" view in `src/main.jsx`: submit, plan/agents/verification display, cancel, history, approval card (Approve disabled unless executable).
- `package-lock.json`: genuine, from a real `npm install`. `docs/CORE-API.md`, `docs/LOGIN-RATE-LIMITING.md`.
## Verification
| Item | Status |
|---|---|
| Phase 3.0 ZIP integrity + 171 baseline | PASS |
| Full suite 194/194 (23 new: API, approvals, session, client logic) | PASS |
| `vite build` | PASS (chunk-size warning only); no secret strings in bundle (grep) |
| CORE API with MOCK providers (success, errors, dup, cancel, injection, redaction) | PASS |
| Live provider inference | NOT TESTED (no credentials) |
| UI in a browser / tablet layout | NOT TESTED (component only compiled; logic tested without DOM) |
| Approval Approve→execute flow | NOT IMPLEMENTED (no executable tools; tokens tested only) |
| Cross-user task access | PASS for session-bound keys/tokens; server stores no tasks |
| Global duplicate prevention / login rate limit | NOT IMPLEMENTED (per-instance only / WAF rule proposed, unapplied) |
| SheetJS patched build | BLOCKED (cdn.sheetjs.com unresolvable here); reading stays disabled; lockfile pins vulnerable xlsx@0.18.5 |
| Knowledge, Maintenance, Data&Excel, Device agents | NOT IMPLEMENTED |
| `npm audit` | NOT TESTED |
## Agents (all: registered, CORE-callable, tested with mock provider; live NOT TESTED)
CORE, Planning, Research, Coding, Debugging, Verification (deterministic), Security Guardian (deterministic gateway; regex injection scan is supplementary — real enforcement is that agents have no tool access and tool calls pass `authorize`).
## Continuation
Owner action: upload official SheetJS CE ≥0.20.2 tarball. Next phase 3.2: live-provider smoke test with real server env; server-side task store + approval nonces; first real tool behind the gateway; then Excel agent. Start at `api/core-task.js` and `src/lib/agents/gateway.js`.
