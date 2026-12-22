# Decisions (2026-12-03)
1. Guardian preflight is mandatory on EVERY provider-bound path, including direct answers (core.js). Provider sees only redacted text.
2. Sheets writes: atomic claim before any Google call; ambiguous outcomes are never auto-retried; expired locks are not proof of non-write; overlapping ranges are serialised by range locks; if two overlapping writers race, BOTH back off (a tie-break could let both write). Reconciliation reads evidence and never writes.
3. Planner: empty plan from the model means "unsupported goal" (HTTP 422), not provider failure. Tool allowlist unchanged (4 local tools).
4. Mission steps carry derived capability states; a ticked box is "completed_unverified"; only CORE evidence flagged verified becomes "verified". Storage is labelled device-local.
5. Rejected: re-enabling the vulnerable xlsx parser; process-local locks as global; paid fallback gateways; creating external databases without authorisation.

## 2026-12-04 additions
6. Range-lock argument (claim-then-recheck): each writer claims its own lock key, then re-lists. If both proceeded: A.claim < A.relist < B.claim < B.relist, so B's re-list sees A, a contradiction. At most one proceeds PROVIDED claim/list are linearizable. Separate get/list/putIfAbsent calls are not one transaction; on an eventually-consistent store the argument fails. Tested deterministically with barriers on a shared store. A transactional coordinator (D1 batch or Durable Object per spreadsheet) is stronger and remains FUTURE WORK.
7. Reconciliation takes only an operation id; intended values and before-image come from the stored record; it never writes to Google; a retry after "not applied" needs a NEW approval.
9. One intermittent failure in about 11 full runs: test/file-adapter-33 "3.4 simultaneous stale-lock takeover" (real-time, 5 child processes). Not reproduced in 6 CPU-loaded isolated runs or 6 further full runs. FileAdapter test files take ~30 s and ~7 s alone, so a slow or contended machine can exceed their timing assumptions: a plausible but UNPROVEN explanation of the reported stall.

## 2026-12-05 decisions
10. The custom Cloudflare Worker gateway (infra/cloudflare-gateway) was REMOVED at the owner's direction. Primary gateway is FreeLLMAPI directly (provider priority: FreeLLMAPI → OmniRoute (optional) → other configured → Vercel AI Gateway (opt-in, off)). The earlier "8." Worker/MCP note is obsolete.
11. HTTP 401 from /models stays a hard refusal (no stale-model fallback). New: env keys are sanitised (trim, quotes, "Bearer " prefix), and /api/models returns a secret-safe diagnosis class; ?probe=1 runs ONE real chat completion — only that proves inference.

## 2026-12-05 (3.9F)
12. Routing policy: hard `requires` only where a task cannot work without a capability (none declared yet); soft `prefers` (json_mode for planning/verification) never blocks because outputs are schema-validated deterministically. Unknown capabilities stay unknown; failures are remembered for 5 minutes; manual selection is never altered.
13. Reviewer independence = different provider/model from the generating agents when an alternative exists; otherwise the result is flagged independent:false rather than pretending.
14. FileAdapter reaper guard is liveness-aware (owner pid) with token fencing before the rename; a distributed lock is out of scope (same-host adapter).

## 2026-12-09 (4.2c)
- A 429 is never assumed to be monthly quota exhaustion. Mission pause requires a classified `storage_quota_exhausted`; ordinary rate limits/timeouts get bounded read retries only.
- Imports use a write-ahead intent journal + read-based reconciliation instead of claiming atomic rollback; limits documented in `docs/PHASE-4.2C-REPORT.md`.
- Resuming a quota wait goes through `resume_external` (health probe + task reconciliation), not a plain transition.
- Export never truncates: it fails with `export_too_large`/`export_incomplete` instead.
- Turso-vs-Upstash decision NOT reopened.


## 2026-12-10 — Phase 4.2e
- Artifact bytes: provider-independent `ObjectBackend` behind `ArtifactStore`; metadata stays in the KV/Turso adapter. `ARTIFACT_BACKEND=object` with no adapter fails closed (no silent local fallback).
- No provider selected. Research in PHASE-4.2E-OBJECT-STORAGE-RESEARCH.md; owner decision and dependency approval required. Turso Free decision unchanged (Supabase acquisition of Turso noted, 2026-10-02).

## 2026-12-10 — Phase 4.2f
- A storage quota error wrapped as the `cause` of a domain error (e.g. `edit_outcome_uncertain`) is classified as quota exhaustion, with the uncertain side effect flagged; the batch is never auto-retried.
- Import recovery stays journal + read-based reconciliation; UI never says "atomic". Reconcile (journal-only) needs no confirm; rollback needs explicit confirm.
- Only an `uploading` artifact row may become `stored`; callers must not record an unconfirmed upload as stored/verified.
- Still no object-storage provider selected; owner decision pending.

## 2026-12-11 — Phase 4.2g
- Object-provider `list` contract extended backward-compatibly: array = complete listing; `{items, cursor}` = paged. `reconcile` is all-or-nothing: an incomplete/inconsistent scan is an error and never drives deletions.
- Metadata scans for artifacts page with the existing `after` cursor on every adapter (Memory/File/Turso/Upstash); a cursor-ignoring store is refused, never truncated.
- Lost responses are a TRANSPORT fact: Chromium silently replays a POST whose connection died before any response byte. No app-level retry was added; server idempotency (journal re-read) is the defence and is regression-tested.
- Live Turso validation stays owner-run and opt-in (`qa/live/turso-live-check.mjs`, explicit confirmation env var, disposable prefix). No credentials were requested.
- Phase 4.2 stays PARTIAL: production build and production-bundle browser QA could not be run.

## 4.2i decisions
- Lost-response safety invariant = exactly one app-level request plus server-side idempotency; transport replays (<=3 observed) are a browser behaviour, not an app retry.
- No dependency changes without owner decision on `xlsx` (parser disabled; exporter still imports it) and Vite 5→8.
- Checkpoint (13) was reused from the previous workspace under explicit owner authorization (not a fresh upload).
## Phase 4.2l decisions (2026-12-12)
- Overwrite approval during import must be bound to a server-issued, signed, short-lived preview token covering the exact record snapshot (key, version, value hash). A client-supplied conflict list is never trusted. No token means no overwrite (fail closed).
- Restore never re-creates active permission grants; grants, skills and pending task approvals are validated against their creation-path invariants. Nothing is silently rewritten.
- Artifact quota/duplicate checks are a per-mission critical section; cross-instance enforcement would need an atomic counter (deferred).
- The original 4.2 gate (object storage, browser QA, full build, live Turso evidence) is not reinterpreted by the engineer; relaxing it is an OWNER decision.
- Stable owner identity: proposed design in PHASE-4.2L-REPORT.md section 4; not implemented; no destructive migration without owner approval.
