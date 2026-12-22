# Phase 4.2q Report — Milestones 1–3 Implemented (2026-12-18, PARTIAL)

**Phase 4.2 status: PARTIAL — NOT CLOSED** (owner live Turso run `npm run live:turso` is still NOT TESTED; full Node 22+ `npm ci && npm test && npm run build` must be run in a network-enabled Node 20/22+ environment).
**Starting source:** Checkpoint 21 (`ALLROUNDER-AI-CONTINUATION-CHECKPOINT-21-PHASE-4.2P-PARTIAL.zip`, 8,978,063 bytes, SHA-256 `73f445b554ad77efb515176b2809b5bda3a948b378fbb8edd9289d2268af8fc3`, manifest 462/462).

## 1. Implemented Changes (Observed)
1. **Milestone 1 — Optional `APP_USERNAME` + Stable `ownerId`:**
   - `api/auth-status.js`: exposes `usernameRequired: Boolean(process.env.APP_USERNAME)`.
   - `api/auth-login.js`: enforces constant-time HMAC username + password check when `APP_USERNAME` is configured; preserves exact backward-compatible password-only login when unset.
   - `src/main.jsx`: renders Username input cleanly when `usernameRequired` is true.
   - `api/_lib/auth.js`: adds `deriveOwnerId()`, embeds `oid` in signed session cookies, and adds `resolveOwnerId()` + `requireOwnerSession()` (stable `ownerId` active when `ENABLE_STABLE_OWNER_ID=true`, while `sessionId` remains per-login for revocation and single-use approval binding).
   - `.env.example`: documents `APP_USERNAME`, `ENABLE_STABLE_OWNER_ID`, and `TERMUX_BRIDGE_TOKEN`.
2. **Milestone 2 — Multi-Model Chain-of-Thought Engine (`dual_small_worker`):**
   - `api/_lib/orchestrator.js`: adds opt-in `mode: 'dual_small_worker'` to `Orchestrator.create()` and `#generateDual()`:
     - Stage 1: Strong planner (`tier: 'strong'`) creates validated JSON plan.
     - Stage 2: Dispatches two economical workers (`worker_a`, `worker_b`) concurrently via `Promise.allSettled`, recording both calls/usage.
     - Stage 3: Runs deterministic `checkOutputs()` on both; accepts immediately on hash agreement (`dual_worker_agreed`), adopts single passing worker (`single_worker_passed`), or escalates to a Strong synthesizer (`role: 'synthesizer', tier: 'strong'`) only on disagreement (`strong_synthesized`). Preserves `waiting_external_service` on provider outages.
3. **Milestone 3 — Scoped Termux Local Bridge Contract & Tablet Runner:**
   - `api/_lib/termux-bridge.js`: strict deny-by-default allowlist (`termux.open_url`, `termux.notify`, `termux.clipboard_set`, `termux.run_approved_test` with fixed presets only—never arbitrary shell), URL/secret validation, Level-3 enforcement for `termux.run_approved_test`, CAS claim, single-use nonce completion, replay rejection, and `redactDeep` output sanitization.
   - `api/device-bridge.js`: owner enqueue/list/cancel via `requireOwnerSession` + authenticated outbound Termux runner `claim`/`complete` via constant-time `x-bridge-token` (`TERMUX_BRIDGE_TOKEN`, fail-closed `503` when unset).
   - `companion/termux-bridge/bridge.mjs` + `companion/termux-bridge/README.md`: zero-dependency Termux outbound polling runner using `execFile` (zero shell execution) + setup guide for `freellmapi-main`, `cloudflared --protocol http2`, and `termux-api`.
4. **Node 18.18+ compatibility fix:**
   - `api/_lib/zip-inspector.js`: added IEEE-802.3 CRC-32 fallback when `zlib.crc32` is absent on Node <22.2 (matching `package.json` `engines: ">=18.18"`).
5. **Regression tests:**
   - `test/phase-42q-milestones.test.js`: 7 new tests covering Milestones 1, 2, and 3.

## 2. Verification Observed (Offline Node v18.20.4 VM)
- `node --test test/phase-42q-milestones.test.js test/auth.test.js test/hardening-208.test.js test/gateway.test.js test/orchestrator.test.js`: **55/55 PASS** (0 fail, MOCKED).
- `test/phase-35.test.js` auth-status, login rotation, logout, and frontend contract checks: **PASS** (2 core-task tests fail in Node 18 due to global `crypto.randomUUID` requiring Node 19+).
- `npm ci`, full `npm test` (943 tests expected on Node 22+), `npm run build`, `npm audit`, Chromium browser QA: **NOT RUN / BLOCKED** in this offline Node 18.20.4 VM.
- Live Turso (`npm run live:turso`), live FreeLLMAPI inference, physical Android Termux run: **NOT TESTED**.
