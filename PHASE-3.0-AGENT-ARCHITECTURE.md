# Agent Architecture
USER → CORE (classify) → plan (minimum agents) → specialists (structured JSON, isolated context) → Permission Gateway for tools → deterministic Verification → USER.
- `agents/registry.js` — declarations (budget, timeout, retries, preferred model class). `status:'planned'` agents cannot run.
- `agents/core.js` — `classify`, `Core.handle`, `verifyResults`, `explain`. Simple requests answered directly with zero agents.
- `agents/task-engine.js` — states: created→planned→awaiting_approval→running→verifying→completed; plus blocked/failed/cancelled/requires_user_input. Illegal transitions throw. `runBounded` = timeout + abort + retries only for `provider_error`; sensitive actions are never auto-retried.
- Model calls go through an injected `invoke` (to be bound to the existing provider-independent gateway; no per-agent provider system). Manual provider/model choices must not be overridden.
- Verification statuses: PASS / FAIL / BLOCKED / NOT TESTED / IMPLEMENTED, NOT VERIFIED. Coding output is always "IMPLEMENTED, NOT VERIFIED" until tests are actually run.
