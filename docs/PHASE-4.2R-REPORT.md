# Phase 4.2r Report — Vercel 12-Function Consolidation, Full UI/API Wiring & Termux Launcher (2026-12-18, PARTIAL)

**Phase 4.2 status: PARTIAL — NOT CLOSED** (owner live Turso run `npm run live:turso` is still NOT TESTED; full Node 20/22+ `npm ci && npm test && npm run build && npm audit` must be run in a network-enabled environment).
**Starting source:** Checkpoint 22 (`ALLROUNDER-AI-CONTINUATION-CHECKPOINT-22-PHASE-4.2Q-PARTIAL.zip`, 8,993,024 bytes, SHA-256 `c3fae22ee62e1d62822d5ef9a6761100417e23e524da1e490b5e81eeab7238d1`, manifest 468/468).

## 1. Critical Fix & End-to-End Wiring (Observed)
1. **Vercel Hobby 12-function limit preserved:** Removed standalone `api/device-bridge.js` (which would have exceeded Vercel Hobby's 12 serverless function cap) and consolidated Termux bridge handling directly into `api/missions.js` (`x-bridge-token` outbound runner `claim`/`complete`) and `api/_lib/run-runtime.js` (`bridge_enqueue`, `bridge_list`, `bridge_cancel` in `SYSTEM_ACTIONS`). Added an automated regression test in `test/phase-42q-milestones.test.js` enforcing `api/*.js <= 12`.
2. **Cross-login owner persistence wired into `api/missions.js`:** Switched `api/missions.js` from `requireSession` to `requireOwnerSession` (`ownerId` when `ENABLE_STABLE_OWNER_ID=true`, falling back to `sid` when unset for 100% backward compatibility). Verified in test that two distinct logins share ownership of queued/completed bridge jobs when enabled.
3. **Dual Small Workers wired end-to-end into UI & client:**
   - `api/_lib/run-runtime.js`: passes `mode: b.mode` in `run_create` to `Orchestrator.create()`.
   - `src/lib/run-client.js`: forwards `mode` in `runApi.create()` and adds `bridgeApi` helper (`list`, `enqueue`, `cancel`).
   - `src/RunPanel.jsx`: adds an Execution Mode selector (`Dual small workers (1 strong planner + 2 small parallel)` vs `Standard (1 worker per step)`).
4. **Termux one-command launcher & Node 18 compat:**
   - Updated `companion/termux-bridge/bridge.mjs` to poll `/api/missions`.
   - Added `companion/termux-bridge/start-allrounder-termux.sh` to start both `cloudflared --protocol http2` (port 3001) and `bridge.mjs` cleanly in one Termux command.
   - Added IEEE-802.3 `crc32` fallback to `api/_lib/release-packager.js` for Node 18.18+ (`engines` compliance).

## 2. Verification Observed (Offline Node v18.20.4 VM)
- `node --test test/phase-42q-milestones.test.js test/auth.test.js test/hardening-208.test.js test/gateway.test.js test/orchestrator.test.js`: **56/56 PASS** (0 fail, MOCKED).
- `api/*.js` count verified: **12** top-level serverless functions.
- NOT RUN / BLOCKED in offline Node 18 VM: `npm ci`, full `npm test` (944 tests expected on Node 20/22+), `npm run build`, `npm audit`, Chromium browser QA, live Turso, live FreeLLMAPI, physical Android Termux run.
