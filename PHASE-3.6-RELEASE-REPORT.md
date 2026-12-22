# Phase 3.6 release report (v0.3.6)

## Baseline
Phase 3.5 ZIP: 305,741 bytes, SHA-256 b3caca9836ce477e229d54fe79768b1b4793b44ee798fef55f1fb4c988913f5a, 141 files, integrity PASS. `npm test` on the extracted copy: 318/318 PASS (0 fail, 0 skipped). Untouched baseline preserved separately. Node v22.23.5, npm 10.9.9.

## Verification matrix
| Area | Status |
|---|---|
| Unit/integration tests (`npm test`) | PASS — see final run in delivery message (318 baseline + 10 new) |
| Dependency install (`npm ci`) | BLOCKED — registry unreachable; npm crashed ("Exit handler never called") |
| TypeScript / lint | NOT TESTED — not configured in project |
| Vite production build | BLOCKED — vite, @vitejs/plugin-react, lucide-react, xlsx not installable offline |
| Real-bundle browser QA (33 Phase 3.5 checks + 44 px) | BLOCKED — needs the bundle. Runner verified to exit 2 with a clear message |
| Responsive QA 1024x768 / 800x1280 / 360x740 | NOT TESTED in 3.6 (Phase 3.5 report: 33/33 at 40 px threshold) |
| Touch-target 44 px | CSS corrected + source-level tests PASS; rendered measurement NOT TESTED |
| Manual provider/model selector, approval expiry/reject/cancel UI, result rendering in real bundle | NOT TESTED in browser (carried over from 3.5); server-side semantics covered by earlier phase tests (phase-32/33/34, core-api-31) |
| Live provider inference | NOT TESTED |
| `npm audit` | BLOCKED — no registry. Last known (3.5): SheetJS, esbuild, Vite dev-server advisories |
| SheetJS upgrade | BLOCKED — official CE >= 0.20.2 not retrievable/verifiable; workbook reading stays disabled |
| Physical Android tablet | NOT TESTED |

## Security status
Unchanged from 3.5: fail-closed sessions (503 `session_verification_unavailable`), session-bound exact-argument single-use approvals (within storage scope), FileAdapter fencing/identity-checked takeover, workbook reading disabled. No auth/approval/storage code was modified in 3.6; the existing 3.3–3.5 regression tests (including FileAdapter race tests) pass.

## Agents
Implemented and callable via CORE (7): CORE, Planning, Research (model-based, no web retrieval), Coding, Debugging, Verification, Security Guardian. Not implemented: Knowledge & Memory, Maintenance, Device & Tool Operator. Blocked: Data & Excel.

## Storage
MemoryAdapter process-local; FileAdapter same-host only; no shared store; no global revocation, idempotency or approval-nonce guarantee.

## Production
Not touched: no deploys, env, domain, firewall or project changes; no network access was used.

## Remaining blockers
1. Run `npm ci && npm run build && node qa/real/server.mjs & npm run qa:real` on a machine with registry access; expect possible 44 px violations or layout changes from the new CSS rule (unmeasured).
2. Add real-bundle scenarios for manual selectors, approval expiry/reject/cancel, result rendering.
3. Obtain and verify official SheetJS CE >= 0.20.2; then test workbook paths.
