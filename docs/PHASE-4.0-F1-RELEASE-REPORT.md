# ALLROUNDER AI — Phase 4.0 (F1 checkpoint) release report

Starting point: 3.9L.1 checkpoint (SHA-256 cba69afb…bd1b94, verified before extraction). Honest checkpoint — NOT the final-complete release.

## What was built (all server-side, tested with MOCKED providers)
| Area | Status | Where |
|---|---|---|
| F1 CORE worker orchestration engine | IMPLEMENTED, mock-tested | `api/_lib/orchestrator.js` |
| Server-enforced permission policy (L1/L2/L3, deny-by-default) | IMPLEMENTED, tested | `api/_lib/policy.js` |
| First-contact grant (narrow Level-2 permission, decision only) | IMPLEMENTED, tested; **no sender exists** | `policy.js` `PolicyStore` |
| Unified skill/knowledge store: index, retrieval, versions, validation, approval, rollback, changelog | IMPLEMENTED, tested | `api/_lib/skills.js`, `builtin-skills.js` |
| Notification records + history, idempotent | IMPLEMENTED (server). No UI, no push | `api/_lib/notifications.js` |
| Tier routing (owner-declared strong models) + per-model token accounting | IMPLEMENTED, tested | `model-router.js`, `model-registry.js`, `inference.js` |
| Gateway runtime-config diagnosis (no secrets) | IMPLEMENTED; live check NOT TESTED | `run-runtime.js` `diagnoseConfig` |
| Run → ChangeControl apply path with provenance `orchestration_run` and bound independent review | IMPLEMENTED, tested | `change-control.js` |
| API wiring (no new serverless function: 12-function limit) | IMPLEMENTED | `api/missions.js` actions `run_*`, `skills_*`, `grant_*`, `notifications_*`, `config_diagnose`, `first_contact_decide` |

## Engine behaviour (verified by tests)
plan (strong tier, validated deterministically) → bounded subtasks (exact objective, only listed context files, allowed paths, criteria; credential files excluded) → worker (tier-routed) → deterministic checks (path/scope/secrets/elision/JSON/JS syntax by compile-only) → independent review (reviewer routed away from authoring models; a non-independent review is labelled `self_reviewed_not_independent` and earns no review credit) → bounded correction (max 3 attempts, 40 calls, 250k tokens) → `awaiting_approval` → user's Level-3 apply → `completed` only when all non-informational criteria pass. One model call per `run_step`. Leases prevent duplicate execution; interrupted attempts are reclaimed once; provider outage → `waiting_external_service` (resumable, not an attempt); cancel discards in-flight output.

## Verification results
- Test suite (Node, no installed dependencies): 617 tests, 615 PASS, 2 FAIL. The 2 failures are the PDF tests: `pdfjs-dist` could not be installed (package installs refused in this workspace). They passed at the 3.9L.1 baseline per its report; NOT re-verified here. New tests: 35 (`phase-f1-orchestrator`, `phase-g-policy-skills`) — all PASS.
- `npm ci`: **BLOCKED** (network/package installs disabled). `package-lock.json` unchanged; no dependency added.
- Production build (Vite): **BLOCKED** (no node_modules). No frontend file was modified, so the UI is unchanged from 3.9L.1.
- `npm audit`: **NOT TESTED** (needs network).
- Browser / tablet / PWA QA: **NOT TESTED**.
- Live FreeLLMAPI `/models` and real inference, CORE against real providers, Google Sheets, browser companion: **NOT TESTED** (no access; mocks are not live success).
- Security: policy/authorization, scope, credential-leak, ownership and hash-binding tests PASS (mocked). No independent security audit performed.

## NOT done (remaining scope)
F1 UI (run panel, approvals, progress) · F2 project-agent extras (sandbox for tests: BLOCKED until an approved execution environment) · F3 product research/Pinterest tooling (skill text only) · F4 Grok/Instagram integrations (policy grants only) · PWA install/update/push notifications and tablet QA · durable shared storage decision · sandbox provider investigation with current docs (not done this session) · mission↔run completion linkage (runs report their own completion; Mission Control `transition` unchanged) · live gateway diagnosis · Phase H certification · unified-agent migration of the older specialist agents (`src/lib/agents/*`) onto skills.

## Owner decisions pending
1. Declare strong models via `ALLROUNDER_STRONG_MODELS` (optional; otherwise evidence order only).
2. Durable storage (Vercel KV / Blob) so runs, skills and notifications survive cold starts — the in-process adapter is NOT durable across Vercel instances.
3. Approve an isolated execution sandbox for project tests (no paid service provisioned).
4. Optional `ALLROUNDER_USER_ADDRESS` (default "Arjun sir").

## Deploy / rollback
No deployment was performed. Deploy as a Vercel **Preview** from this source only with your authorisation; behaviour is additive (new actions in `api/missions.js`; routing change is opt-in via new options). Rollback: redeploy the 3.9L.1 checkpoint ZIP; no data migration was introduced.
