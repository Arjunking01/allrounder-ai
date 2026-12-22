# CORE API — POST /api/core-task
Auth: HttpOnly session cookie (same as other routes); same-origin only; body ≤ 64 KB; `Cache-Control: no-store`.
Request: `{ request: string(3–4000), idempotencyKey: string(8–64 [A-Za-z0-9_-]), mode?: "auto"|"manual", providerId?, model?, context?: [{label≤60,text≤8000}] ≤3 items, ≤16000 total }`. `context` is UNTRUSTED data (wrapped, redacted, never instructions).
Response 200: `{ task:{id,request,category,risk,agents,plan,state,budget,results[],verification[],finalOutput,approvalRequests[],warnings[],history[],createdAt}, agentsUsed[], explanation, duplicate? }`.
States: created, planned, awaiting_approval, running, verifying, completed, blocked, failed, cancelled, requires_user_input.
Errors: 400 invalid · 401 no/invalid session · 403 cross-origin · 405 · 409 `duplicate_request` (same key in flight) · 503 `not_configured` · 502 `provider_exhausted`/`task_failed` · 504 `timeout`. Messages are redacted.
Controls: whole task ≤ 50 s; token budget 12,000 (per-agent `max_tokens` sent upstream, usage charged after each call); each agent output ≤ 12,000 chars and must match its required-field contract; upstream inference reuses the existing routing (≤4 attempts per agent call, manual mode never substitutes a model); client disconnect cancels the task; identical (session,key) returns the cached result.
Limits (honest): tasks are not stored server-side (history is browser-local); duplicate guard is per serverless instance (best-effort, not global); cancellation = connection close; no agent has tool access, so no approval can currently be granted — signed approval tokens (`api/_lib/approval-token.js`) exist and are tested but no executable tool consumes them yet, and single-use nonce storage is not implemented.

## Phase 3.2 additions

* `POST /api/core-task` accepts optional `workspace: { id, files?: string[≤5], search?: string }`. `id` must be configured in `WORKSPACE_ROOTS`.
  For coding / bug / research / decision tasks CORE lists the workspace (level 1, no approval) and requests **one approval per file read / search** (level 2). The task then has state `awaiting_approval` and `approvalRequests[]` (each with a one-time `token`, exact `args`, `agent`, `reason`, `consequences`, `expiresAt`).
* `GET /api/core-task` → `{ tasks, storage, workspaces }` (caller's own tasks only). `GET /api/core-task?id=task-…` → one task; for `awaiting_approval` it re-signs the SAME pending approvals (same nonce/expiry) for the owning session so a reloaded page can still approve.
* `POST /api/core-action` `{ action: 'approve'|'reject'|'cancel', taskId, approvalId?, token? }`. Approve: server verifies signature, expiry, session, task, scope, tool and exact stored arguments; runs the gateway; atomically consumes the nonce; executes only the approved read; records the result; resumes CORE when all approvals are decided. Errors: 403 (token invalid/mismatch), 404 (unknown or not yours), 409 (replayed / task cancelled / not awaiting), 410 (expired).
* Responses include `storage: { adapter, durable, sharedAcrossInstances, globalIdempotency }` — read it; do not assume durability.

## Phase 3.3 additions

* **Manual routing is checked up front.** With `mode: "manual"`, `/api/core-task` first verifies the exact `providerId` + `model` against the shared catalogue (`checkManualSelection` in `api/_lib/inference.js`, the same code path chat uses). Failures return before any task, idempotency claim or provider call exists: `400 provider_unavailable`, `400 model_unavailable` (`retryable:false`), `503 not_configured`. A manual model that fails *upstream* is never retried on another model; the task fails with that model's error.
* **Pending approval expiry** is applied on every `GET /api/core-task` (list and single) and when an expired approval is submitted (`410 expired`): the approval becomes `expired`, the task `blocked` with an explicit message, and no token is re-issued.
* `storage` now also carries `scope` (`process|same-host|global`), `globalApprovalConsumption`, `sessionRevocation`.
* Auth: `POST /api/auth-logout` → `{ ok, revocation }`; login rotates the session. CSRF/content-type rules: see SECURITY.md.
* `GET /api/models` feeds the CORE provider/model pickers (client helpers `fetchModelCatalogue`, `routingSelection`, `reconcileSelection` in `src/lib/core-client.js`).
