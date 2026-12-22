# ALLROUNDER AI — Phase 3.5 release report (v0.3.5)

## Baseline (PASS)
Archive ALLROUNDER-AI-PHASE3_4-COMPLETE.zip (uploaded filename): 292,749 bytes, SHA-256 1d5cc700a6ee8353d8a4b6a6d6e9d673e89ca9d9c3b0ea9ad92280b22625c7a6 (matches), ZIP test OK, 132 files, extracts under `work-release/`, no .env / node_modules. `npm test` => **306/306** reproduced. Untouched copy kept during the work.

## Status matrix
| Item | Status | Evidence |
|---|---|---|
| Phase 3.4 baseline 306 tests | PASS | reproduced |
| All tests after changes | PASS | 318/318, 0 skipped |
| `npm ci` (existing lockfile, unchanged) | PASS | registry reachable; lockfile byte-identical |
| `vite build` | PASS | 1592 modules; JS 667.5 kB (217 kB gzip), CSS 25.5 kB; warnings: >500 kB chunk, local-files.js static+dynamic import (both pre-existing, not fixed) |
| `npm audit` | 3 advisories (xlsx; esbuild/vite dev-server) | xlsx workbook reading is disabled; esbuild issue affects the dev server only; no force-upgrade done |
| Fail-closed session verification | PASS | `phase-35.test.js`; covers valid / revoked / forged / expired / store-down on core-task, approve/reject/cancel, workspace, models, chat, agent-plan, status, login, logout, recovery |
| Frontend outage behaviour | PASS (real bundle) | 503 shows a temporary error, prompt kept, still signed in, recovery works |
| FileAdapter reaper | PASS | old guard hazard reproduced (3 of the new tests fail on the 3.4 reaper code with an injected pause hook); fixed; 5 new tests incl. real processes |
| Concurrent CAS / nonce / idempotency / frozen holder / interrupted write | PASS (pre-existing 3.3/3.4 real-process tests, still green) | not re-written |
| Real-bundle browser QA | PASS for what it covers: 33/33 | Chromium emulation 1024×768, 800×1280, 360×740 |
| Broader UI checks (manual provider/model selector states, approval expiry, reject/cancel cards, result rendering) | NOT TESTED in the real bundle in this phase | covered only by Phase 3.x unit/stub tests |
| Physical Android tablet | NOT TESTED | |
| Live provider inference | NOT TESTED | no server credentials |
| Workbook reading | DISABLED (unchanged) | SheetJS patched package not verified |
| Shared store | NOT IMPLEMENTED | revocation/idempotency/nonce remain process-local or same-host |
| Production | NOT TOUCHED | no deploy, env, domain or firewall action |

## Environment notes
Google Fonts could not be fetched in the sandbox (no external DNS); that was excluded from the QA error check as environmental. The real-bundle QA uses the real `dist/` and real `api/` handlers with a mocked upstream provider and a switch that simulates a revocation-store outage (`qa/real/server.mjs`).

## Known limitations
See README and SECURITY.md: process-local revocation on default adapter, same-host-only FileAdapter, no global rate limit, Research is model-only, three agents unimplemented, Data & Excel blocked.
