# ALLROUNDER AI — Phase 3.7 release report

Baseline: `ALLROUNDER-AI-PHASE3_6-COMPLETE.zip`, 316,349 bytes, SHA-256 `d1a59586…ee98`, 147 files, integrity PASS, 328/328 tests reproduced. Node v22.23.5, npm 10.9.9.

## Verification matrix
| Check | Result |
|---|---|
| `npm ci` (before and after lockfile reconciliation) | PASS |
| Unit/integration/API-handler tests (mock provider) | PASS (see archive section for final count) |
| TypeScript / lint | NOT TESTED — no such scripts are configured |
| `npm run build` (real Vite 5.4.21) | PASS, ~6 s; 2 warnings (large chunk, dynamic/static import overlap) |
| `vite preview` (127.0.0.1) | PASS — index and hashed bundle served HTTP 200 |
| Real-bundle browser QA, existing | PASS 36/36 |
| Real-bundle browser QA, extended | PASS 100/100 |
| Responsive QA 1024×768, 800×1280, 360×740 | PASS (overflow, clipping, overlap; closed drawer excluded, see below) |
| Touch targets ≥44px (both dimensions) | PASS at all three viewports, 4 UI states each |
| Manual routing exactness | PASS (exact host+model on every upstream call; no fallback when the chosen model fails; mismatches rejected with 4xx before any upstream call) |
| Approval lifecycle | PASS (pending, expiry display, server-side expiry, reject, cancel, invalid/tampered token, wrong session, duplicate) |
| Session outage / recovery | PASS (503 `session_verification_unavailable`, no task created, approval not consumed, login rotation fail-closed with no cookie issued, logout reports `revocationRecorded:false`) |
| `npm audit` | RAN — 3 findings, see below |
| SheetJS official verification | BLOCKED |
| Live provider inference | NOT TESTED (no authorised credentials) |
| Physical Android | NOT TESTED |
| Empty-result / very-long-result rendering | NOT TESTED |

Browser: Chromium 153.0.8010.12 (preinstalled at `/opt/pw-browsers`; the Playwright CDN download was blocked by the sandbox network allowlist). All browser results are emulated viewports, not a physical device.

## Dependency audit (`npm audit`)
- esbuild / vite (moderate): affects the Vite **dev server** only; not in the production bundle. Fix requires a major vite upgrade — deferred, not forced.
- xlsx 0.18.5 (high; CVE-2023-30533, CVE-2024-22363): no fix on npm. See SheetJS.

## SheetJS decision: BLOCKED, unchanged
npm `latest` for `xlsx` is still 0.18.5. Fixed versions (≥0.20.2) are distributed from `cdn.sheetjs.com`, which is unreachable from this environment, so provenance, integrity, licence and compatibility could not be verified. The declared dependency and lockfile are untouched. Workbook reading remains disabled and Data & Excel remains blocked. The vulnerability is NOT fixed. Required to re-enable: install the official ≥0.20.2 tarball from SheetJS, verify its integrity, audit call sites, run parser tests on untrusted files.

## Registered tools (actual)
- Local deterministic tools (`src/lib/tool-engine.js`, also registered in CORE): `text.analyze`, `text.to_bullets`, `json.validate`, `csv.inspect` — the "four tools" in older docs/tests.
- CORE read-only workspace inspector (needs `WORKSPACE_ROOTS`): `workspace.list` (level 1), `workspace.read_file` and `workspace.search` (level 2, per-call approval).
- Declared but not functional: `web.public_search` (no verified retrieval implementation; Research is model-based only), `android.app_control` and `message.send` (marked unavailable).
So the four-tool statement is true for the local engine only; the CORE registry additionally has the three workspace tools.

## Observations (not defects fixed)
- At 360px the closed sidebar drawer is off-screen but not `inert`/hidden, so its buttons remain keyboard-focusable (minor accessibility item; recommend `visibility:hidden` when closed).
- Manual mode pre-selects the first provider but requires an explicit model; submission is blocked until one is chosen (no silent substitution).
- Aborting a slow task ("Stop waiting") leaves the typed prompt intact; the server-side task ends `failed`, not stuck.

## Agents
Implemented (7): CORE Orchestrator, Planning, Research (model-based), Coding, Debugging, Verification, Security Guardian. Not implemented: Knowledge & Memory, Maintenance, Device & Tool Operator. Data & Excel blocked on SheetJS.

## Infrastructure limits
MemoryAdapter is process-local; FileAdapter is same-host only. No global shared store exists: no global revocation, idempotency or approval-nonce guarantee.

## Production
Untouched. No Vercel call, deployment, or credential was used.
