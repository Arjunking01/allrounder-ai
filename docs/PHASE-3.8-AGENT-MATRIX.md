# Agent implementation matrix (Phase 3.8) — evidence from the extracted source

Legend: PASS = verified by automated tests in this archive (mocked network where stated); BLOCKED = specific external dependency; NOT TESTED = no valid verification.

| # | Agent | Kind | Status | Evidence (code / test) | Limits |
|---|---|---|---|---|---|
| 1 | CORE Orchestrator | code | PASS | `src/lib/agents/core.js`; tests A–I, `agents-30`, `core-api-31` | Request understanding is rule-based (regex), not semantic; plans are template dependency graphs. |
| 2 | Reasoning & Planning | model | PASS (mock provider) | scenario A, C | Live model quality NOT TESTED. |
| 3 | Research | model | PASS (mock) for structure; **live web retrieval BLOCKED** | scenario A; no search API/credentials/network available | Model knowledge only; verification and report say so explicitly. |
| 4 | Coding | model | PASS (mock) | scenario B | Proposals only; runs no tests (reported "IMPLEMENTED, NOT VERIFIED"). |
| 5 | Debugging | model | PASS (mock) | scenarios B, B2 | Does not execute code. |
| 6 | Verification & QA | deterministic | PASS | `verifyResults`, conflict detection, scenarios B2/E2/H | Verifies structure, invariants, evidence (read-back); does not run project tests/builds. |
| 7 | Security Guardian | deterministic | PASS | `preflight`/`gateOutputs` run in every task; gateway; injection/secret test | Pattern-based. |
| 8 | Knowledge & Memory | local | PASS (memory adapter) | `src/lib/knowledge.js`, scenario F/F2, `/api/knowledge` | Durable only with a durable adapter (ADR). Retrieval is keyword-scored, not semantic. |
| 9 | Maintenance | local | PASS | scenario G | Diagnoses and recommends only; no repair actions. |
| 10 | Data & Excel | local | PASS for CSV/TSV + Sheets values; **workbook parsing BLOCKED (SheetJS)** | scenarios C, C2, D, E | `.xlsx/.xls` stay disabled. |
| 11 | Device & Tool Operator | local | PASS for registered local tools; **Android/messaging BLOCKED** (no verified integration) | device test | Only `text.analyze`, `text.to_bullets`, `json.validate`, `csv.inspect` execute. |

Google Sheets connector: IMPLEMENTED + mocked-tested; live connection NOT TESTED (no credentials).

Registered tools (actual): text.analyze, text.to_bullets, json.validate, csv.inspect (local, level 1); web.public_search (declared, no retrieval implementation); android.app_control, message.send (unavailable); workspace.list/read_file/search (read-only, need `WORKSPACE_ROOTS`; reads need approval); sheets.read_range (L2), sheets.write_range (L3), memory.save, memory.forget (L2) — all approval-gated per call.
