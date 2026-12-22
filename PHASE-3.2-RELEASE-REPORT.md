# Phase 3.2 release report — see final chat report for archive hash/size.
## Verification matrix
| Item | Label | Evidence |
|---|---|---|
| Phase 3.1 ZIP hash/size/integrity/107 files | PASS | 210520 B, SHA-256 26082aec…0d64d2, `unzip -t` clean |
| 194-test baseline from clean extraction | PASS | 194/194 |
| `npm ci` | FAIL (BLOCKED) | sandbox has no npm registry access; lockfile unchanged |
| `vite build` | BLOCKED | needs `npm ci`. JSX syntax checked + esbuild bundle only |
| Phase 3.2 automated tests | PASS | 242/242 (194 + 48), 5 repeat runs stable |
| Task store: create/read/update/ownership/CAS/idempotency/nonce atomicity (memory + 2-instance file) | PASS | tests |
| Global (cross-instance Vercel) idempotency / nonce | NOT PROVIDED | no shared store; documented |
| Durable history on Vercel | NOT PROVIDED | memory default; file adapter is local-only |
| Single-use approvals incl. concurrent replay, expiry, wrong session/task/tool/args, reject, cancel | PASS (single adapter) | tests |
| Read-only workspace inspector on a real temp filesystem (traversal, symlink, hardlink, secrets, size, binary, ext) | PASS | tests |
| Tool through CORE → gateway → approval → agents → verification | PASS (mock provider) | tests + browser |
| Live provider inference | NOT TESTED / BLOCKED | no server credentials here |
| Manual model selection in CORE UI | NOT IMPLEMENTED | API accepts mode/providerId/model and never substitutes (PASS in test); UI exposes auto only |
| Browser QA (Chromium 1280×800 and 800×1280, touch taps) of esbuild bundle | PASS 36/36 | `qa/`; icons and xlsx stubbed; React 19 not the pinned 18 |
| Real Android tablet / vite production bundle QA | NOT TESTED | manual: open Preview on tablet, run the 6 flows in `qa/qa.mjs` |
| Secret scan of source tree | see final report |
| Workbook reading | DISABLED (unchanged) | |
| Login rate limiting | NOT APPLIED | owner firewall rule needed; docs updated |
## Agents (11)
Implemented, structured outputs, budgets, tests: core, planning, research, coding, debugging, verification (deterministic), security (deterministic gate). Research "web_search" capability is still model-only (no real search tool). Not implemented: knowledge, maintenance, data_excel (blocked on SheetJS ≥0.20.2), device_operator.
