# Phase 3.8 changelog (v0.3.8)
Base: Phase 3.7 (335/335). Now 354 tests. Scope: complete the agent system and CORE workflow; no UI redesign.

- `src/lib/agents/core.js` — rewritten orchestration: understanding (needs/missing/read-only), dependency-graph plan, **parallel-safe waves**, mandatory Guardian preflight + output gate with audit records, one bounded corrective retry per agent, **conflict detection + one reconciliation round** (unresolved ⇒ `requires_user_input`, no conclusion presented), approval-gated proposals (memory/sheet writes), resume that never re-runs completed agents, evidence-based final `report` (completed / failed / blocked / generated / approvals / limitations).
- `src/lib/agents/local-agents.js` (new) — Knowledge & Memory, Maintenance, Data & Excel (CSV/TSV + Sheets values; workbook parsing still disabled), Device & Tool Operator.
- `src/lib/knowledge.js` (new) — project-scoped, user-approved memory with provenance, conflict handling, tombstone delete, secret/card refusal.
- `api/_lib/sheets.js` (new) — Google Sheets via service-account JWT (node:crypto, no new dependency): allowlist, range/value validation, read-only scope for reads, before-image, overwrite and duplicate protection, **read-back verification**.
- `api/_lib/tool-exec.js`, `api/_lib/health-snapshot.js`, `api/knowledge.js`, `api/sheets-status.js` (new); `approvals.js`, `core-runner.js`, `core-task.js`, `core-action.js`, `task-store.js`, `default-tools.js`, `guardian.js`, `registry.js`, `task-engine.js` extended (new tools `sheets.read_range`, `sheets.write_range`, `memory.save`, `memory.forget`; transitions `planned|verifying → requires_user_input`).
- Tests: `test/phase-38.test.js` (scenarios A–I + device/guardian/docs); three existing tests updated for intentional changes (11 agents implemented; two new legal transitions).
- Docs: GOOGLE-SHEETS-SETUP, PHASE-3.8-STORAGE-ADR, PHASE-3.8-AGENT-MATRIX, `.env.example`.
- Removed nothing from Phase 3.7 behaviour: all 335 prior tests pass; both browser QA suites (36 + 100) pass on the rebuilt production bundle.
