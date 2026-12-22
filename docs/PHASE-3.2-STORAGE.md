# Phase 3.2 — Storage, idempotency and approval guarantees (what is and is NOT true)

## Adapters (api/_lib/task-store.js)
| Adapter | Durable | Shared between serverless instances | Use |
|---|---|---|---|
| `MemoryAdapter` (default) | No | No | tests, Vercel default |
| `FileAdapter` (`TASK_STORE=file`, `TASK_STORE_DIR`) | Yes, on that disk | Only processes on the same host/disk | local / self-hosted |

The project has **no database or shared KV** and none was created or purchased. Therefore on Vercel serverless:
* Task history is **not durable** (instance memory). The browser no longer stores task history at all; the UI reads the server and says so.
* Duplicate prevention and single-use approval nonces are **atomic within one adapter**, tested with 30-way concurrency, and across two `FileAdapter` instances on one disk. They are **not global** across Vercel instances. A replay routed to a different instance would not see the consumed nonce. **Do not describe this as global idempotency.**
* Mitigations that do hold anywhere: approvals expire in 120 s; the token is bound to session+task+tool+args+scope+nonce; the approved tool is read-only, so a cross-instance replay can at worst repeat a read-only file read.

To get global guarantees: implement the 4-method adapter (`get`, `putIfAbsent`, `compareAndSet`, `list`) against an owner-approved store with conditional writes (e.g. a Vercel-marketplace Redis/KV or Postgres) and return `sharedAcrossInstances: true`. `TaskStore` then reports `globalIdempotency: true`. Needs owner action (account + billing review).

## Lifecycle guarantees implemented
* Atomic idempotency claim per `(session, key)`; replay returns the stored result; fresh running claim → 409; stale (lease 70 s) running or failed claim is reclaimed by exactly one caller (CAS); a task whose tool already ran is **never** auto-retried (`retry_unsafe`).
* Optimistic concurrency (versioned CAS) on every task update; terminal tasks are never overwritten with a different outcome; a `cancelled` task is never overwritten by a late result.
* Ownership: every read/update is keyed by the session id; another session sees 404.
* Cancellation: persisted state is checked before every agent step (cooperative, works across instances); `/api/core-action cancel` additionally aborts the in-flight provider `fetch` when the task runs in the same instance; client disconnect also cancels. A cross-instance cancel cannot interrupt an already in-flight provider call; its result is discarded at the next check/commit. Provider discovery (`/models`) calls are bounded but not abortable.
* Interrupted run after consumed nonce but before execution: approval stays unusable (`approval_replayed`); the user cancels and re-requests. Safe, not smooth.

## Session / auth findings (NOT changed this phase)
* Cookie: HttpOnly, SameSite=Lax, Secure in production, 7-day expiry, HMAC-SHA256 signed, timing-safe compare. **No rotation. Logout only clears the cookie; a copied cookie stays valid until expiry** (no server-side session store exists to revoke it). The session id is random per login; it isolates tasks between logins but is not an identity: re-login starts with an empty task list.
* Origin check rejects mismatched/invalid Origin; a request with **no** Origin header is accepted (SameSite=Lax is the CSRF mitigation for browsers). JSON bodies only; size limits enforced.
* Prompt-injection regexes are supplementary. Enforcement is at the gateway (scope, argument validation, per-call approval) and the tool (path/symlink/size/secret rules). File content is redacted, wrapped as untrusted data and never changes permissions.
