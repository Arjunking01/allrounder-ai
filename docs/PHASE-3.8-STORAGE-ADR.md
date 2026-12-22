# ADR: persistence for sessions, tasks, approvals, idempotency, memory and Sheets operation records (Phase 3.8)

Status: **Accepted as a documented limitation; no external database introduced** (none authorised; free-first).

## Context
All state goes through one adapter interface (`get`, `putIfAbsent`, `compareAndSet`, `list`) in `api/_lib/task-store.js`. Two adapters exist: `MemoryAdapter` (per process) and `FileAdapter` (same host, with locks, fencing, atomic commit). On Vercel serverless neither is shared across instances and neither is durable across cold starts/deployments.

## What each capability actually has today
| Capability | Storage key space | Guarantee today |
|---|---|---|
| Session revocation | `revoked:<sid>` | process-local (Memory) / same-host (File). **No global revocation.** Fail-closed 503 when the store cannot be read (Phase 3.5, retained). |
| Task history/state | `task:<id>` | same scope; lost on cold start with MemoryAdapter. |
| Approval nonces | `nonce:*` | single-use **within the adapter scope only**; not global. |
| Idempotency | claim records | per adapter scope; duplicate submissions across instances are not prevented. |
| **Knowledge & Memory (new)** | `mem:<project>:<id>` | same adapter, so **persistent only if a durable adapter is configured**; project-partitioned by key; owner-scoped (single-user app), not session-scoped. Tombstone deletes. |
| **Sheets operation records (new)** | `sheetsop:<hash>` | before-image + status; same scope. Duplicate-write protection is therefore also scope-limited; the read-back and non-empty-range checks are not storage-dependent. |

## Decision
Keep the adapter interface; do **not** add a database. Memory and Sheets records reuse it so a future shared store fixes every capability at once.

## Options for a shared store (need your authorisation; none enabled)
1. Vercel Marketplace Redis/KV or Upstash free tier — implements the four methods (`SET NX`, Lua/`WATCH` CAS). Smallest change, free tier, best fit.
2. Vercel Blob/Edge Config — not suited to CAS/locks.
3. Postgres (Neon free) — durable, heavier; CAS via row version.

## Consequences until then
No global revocation/idempotency/approval-nonce guarantee; memory is not durable on serverless MemoryAdapter (use `FileAdapter` on a single host, or add the shared store). Maintenance agent reports these as WARN on every run.
