# Agent Capability Matrix (2026-12-03)

## CURRENT (2026-12-12, Phase 4.2l)
Labels: IMPLEMENTED / MOCKED / EMULATED / LIVE-TESTED / BLOCKED / NOT TESTED / PARTIAL / NOT IMPLEMENTED. Nothing below is LIVE-TESTED.
| Capability | State |
|---|---|
| CORE orchestration, planning, verification, Security Guardian | IMPLEMENTED, MOCKED tests; no live inference (NOT TESTED) |
| Specialist roles (Research, Coding, Debugging) | IMPLEMENTED as model prompts, MOCKED; Research is model-based only (no retrieval, no source evidence) |
| Knowledge & Memory, Maintenance | NOT IMPLEMENTED |
| Device & Tool Operator / Android automation / native companion | NOT IMPLEMENTED (Android BLOCKED) |
| Project agent: bounded read/edit with approvals | PARTIAL, MOCKED |
| Isolated sandbox build/test execution | NOT IMPLEMENTED |
| Data & Excel | write-only workbook export IMPLEMENTED (Excel NOT TESTED); workbook reading disabled |
| Backup/restore (preview-bound, journaled, rollback) | IMPLEMENTED, MOCKED/EMULATED; cross-login restore NOT READY (owner identity) |

(Older dated entries below are history; where they conflict with the CURRENT section above, the CURRENT section wins.)

Labels: PASS / IMPLEMENTED / IMPLEMENTED — NOT LIVE-TESTED / PARTIALLY IMPLEMENTED / BLOCKED / NOT IMPLEMENTED / NOT TESTED
| Agent | Status this session | Notes |
|---|---|---|
| CORE Orchestrator | IMPLEMENTED (rule-based intent; direct path now Guardian-gated, MOCKED tests) | model-assisted intent, dependency graph upgrades NOT IMPLEMENTED |
| Reasoning & Planning | IMPLEMENTED — NOT LIVE-TESTED | unchanged |
| Research | PARTIALLY IMPLEMENTED — model knowledge only; live retrieval BLOCKED/NOT IMPLEMENTED | |
| Coding | IMPLEMENTED (proposals only, no execution) | unchanged |
| Debugging | IMPLEMENTED (proposals only) | unchanged |
| Verification & QA | IMPLEMENTED | independence upgrades NOT IMPLEMENTED |
| Security Guardian | IMPLEMENTED — strengthened (direct path, full private-key redaction), MOCKED tests PASS | |
| Knowledge & Memory | PARTIALLY IMPLEMENTED — storage scope process/same-host | shared store NOT IMPLEMENTED |
| Maintenance | IMPLEMENTED | unchanged |
| Data & Excel | PARTIALLY IMPLEMENTED — workbook parsing remains disabled (xlsx advisory) | |
| Device & Tool Operator | android.app_control and message.send remain BLOCKED (no integration) | unchanged, honest |
