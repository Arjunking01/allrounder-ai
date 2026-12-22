# Legacy agents (src/lib/agents) — disposition (analysis only; no migration performed this session)
| Module | Role | Disposition |
|---|---|---|
| core.js | Task-level CORE orchestrator (intent → Guardian → plan → agents → verification) | **Preserve.** The F1 run engine (`api/_lib/orchestrator.js`) is the project-development path; both are gated by the same Guardian/secret rules. Do not add a third orchestrator. Next step: let `core.js` choose "run" for project-scale requests. |
| gateway.js | Tool-call permission gateway | **Preserve.** `api/_lib/policy.js` covers server actions; tool calls still use this gateway. |
| guardian.js | Deterministic secret/privacy checks | **Preserve** (reused by orchestrator via `redactDeep`/`hasSecretContent`). |
| local-agents.js | Deterministic knowledge, maintenance, data_excel, device_operator | **Keep deterministic.** `knowledge` is the candidate to be merged into the skill store (read path); not done. |
| registry.js | Agent declarations (implemented/planned) | **Improve:** add skill ids per agent so retrieval is explicit; not done. |
| task-engine.js, mission-machine.js | State machines | **Preserve.** Runs reuse their conventions; mission linkage added via `linkedRuns`. |
Nothing was removed. Specialist workflows (product research, Pinterest, Grok/Instagram) exist as **skills + policy only**; their tooling is NOT built.
