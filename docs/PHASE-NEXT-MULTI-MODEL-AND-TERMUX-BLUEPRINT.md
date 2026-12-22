# Next-Phase Blueprint: Multi-Model Dual-Worker Orchestration & Termux/Browser Bridge

**Status:** DESIGN BLUEPRINT (Approved direction by owner on 2026-12-18; **NOT IMPLEMENTED**).
**Prerequisite:** Close Phase 4.2 (owner runs `npm run live:turso`) and verify `npm ci && npm test && npm run build` in a Node 20/22+ environment.

## 1. Front-Door Auth & Frictionless Ownership (Immediate Quality-of-Life Upgrade)
- **Username + Password gate (`api/auth-login.js` + login UI):** Support optional `APP_USERNAME` env var checked via constant-time HMAC alongside `APP_PASSWORD`. If `APP_USERNAME` is unset, keep existing password-only login so all existing tests stay green.
- **Stable `ownerId` (`api/_lib/auth.js` + stores):** Implement `docs/OWNER-IDENTITY-DECISION-RECORD-4.2M.md` (stable server-derived `ownerId` for `mission:`, `notif:`, `grant:`, `skill:`, `orun:`, `idem:` ownership, while keeping `sessionId` for session revocation and single-use approvals). This eliminates the cross-login `owner_mismatch` lockout without weakening security.
- **Security balance:** Keep Security Guardian secret redaction, fail-closed auth, path allowlists, and Level-3 approval for destructive/external actions; keep Level-1 planning, reasoning, research, and read-only inspection automatic without repetitive prompts.

## 2. Multi-Model Chain-of-Thought Engine (1 Strong Decider + 2 Small Parallel Workers)
Upgrade `api/_lib/orchestrator.js` and `api/_lib/model-router.js` using FreeLLMAPI direct (running on Termux + local Cloudflare tunnel):
1. **Stage 1 — Strong Planner / Decider (`tier: 'strong'`):** Receives the user mission, decomposes it into a strict JSON task graph with explicit verification criteria, and assigns bounded subtasks.
2. **Stage 2 — Dual Small Workers (`tier: 'economical'`, parallel execution):** Run **two distinct small/fast models concurrently** (`Promise.allSettled`) on independent subtasks OR in **Worker + Cross-Checker** mode on the same subtask (e.g., Worker A drafts/computes, Worker B independently verifies/critiques or solves in parallel).
3. **Stage 3 — Deterministic Gate + Strong Synthesizer:** Run deterministic checks (JSON schema, syntax, secret scan, checksums). If the two small models agree and pass deterministic checks, accept immediately (saving strong-model quota). Only escalate to the Strong model when the two small models disagree or deterministic checks fail.
4. **Budget & Quota Safety:** Respect FreeLLMAPI rate limits, record `Retry-After` and cooldowns per model ID, never evade quotas, and keep per-step serverless execution within Vercel timeouts.

## 3. Termux Local Bridge & Built-in Browser Tablet Execution
Because a web PWA cannot directly control Android apps or shell commands, implement local tablet execution as a **separate, authenticated channel**:
1. **Termux Local Runner (Owner's Android Tablet):**
   - Runs `freellmapi-main` on localhost (e.g. port 3001) exposed via owner's `cloudflared` (`http2`) tunnel for live FreeLLMAPI inference.
   - Runs a lightweight, token-authenticated **Termux Bridge Agent** that polls or connects outbound to ALLROUNDER AI's mission queue (no inbound open ports needed).
   - Executes only **explicitly registered, scoped local actions** (e.g., running approved project tests in an isolated directory, fetching web pages, invoking Termux API intents like `termux-open-url`, `termux-clipboard-set`, `termux-notification`, `termux-toast`—never arbitrary raw shell strings from untrusted model text).
2. **Built-in Browser / Android Companion (Phase E target):**
   - Wrap the React/Vite PWA in a minimal native Android WebView shell (or Capacitor/Android Studio shell) with a user-visible browser tab, address bar, manual sign-in, and explicit copy/result handoff.
   - Respect provider terms; never bypass login, MFA, CAPTCHA, or usage limits.
