# Phase 2.0.7 Continuation Handoff

## Current architecture
Vite + React SPA (`src/main.jsx`, `src/lib/*`) → Vercel serverless functions (`api/*.js`, shared `api/_lib/*`). Auth: password → HMAC session cookie. Providers are OpenAI-compatible gateways configured by env (`FREELLMAPI_*`, `OMNIROUTE_*`, `CUSTOM_GATEWAY_*`; Vercel AI Gateway only with `ENABLE_VERCEL_AI_GATEWAY=true`). Flow: `/api/chat` → validate → `discoverProviderStatus` per provider → `buildProviderAttempts` (verified tier, then unverified; ≤4) → `POST /chat/completions` → `extractContent` validation → JSON with actual provider/model + verification flags.

## Current source state
Based on the supplied **Phase 2.0.5** archive (2.0.6 was not supplied). 104/104 tests pass. Not build-certified: no lockfile, no Vite build.

## Completed in 2.0.7
Discovery failure matrix; invalid-catalogue handling; tiered/de-duplicated attempts; response verification metadata; usage sanitization; planner on shared discovery; frontend send guard / 401 handling / unverified label / Settings status text; 37 new tests; docs.

## Important files and functions
- `api/_lib/gateway.js`: `discoverProviderStatus`, `catalogueFallbackPolicy` (the one place to change fallback policy), `buildProviderAttempts`, `extractContent`, `sanitizeUsage`, `getProviders`, `isProviderWideFailure`.
- `api/chat.js`, `api/models.js`, `api/agent-plan.js`.
- `src/lib/provider-status.js` (`describeProvider`), `src/main.jsx` (`send`, `loadProviders`).
- `test/discovery-routing-207.test.js` (integration matrix), `test/provider-status.test.js`.

## Remaining blockers
1. Dependency install / lockfile / Vite build (registry unreachable from the authoring sandbox).
2. Live inference and real provider behaviour (404-means-unsupported is unverified).
3. Preview deployment, browser and tablet QA.
4. Login rate limiting; `xlsx@0.18.5` advisories.

## Exact next steps
1. On a networked machine: `unzip`, `npm install` (creates `package-lock.json`), `npm test` (expect 104 pass), `npm run build` (expect `dist/`). Commit the lockfile. Do not upgrade versions in the same commit.
2. Set provider env vars on the **Preview** environment of `allrounder-ai-phase1-1` only (never Production); keep `ENABLE_VERCEL_AI_GATEWAY=false`; set `APP_PASSWORD`, `SESSION_SECRET`; deploy a Preview.
3. Open Settings → check each provider's status line; send an auto-mode prompt; confirm the footer shows the real provider/model.
4. If a provider's `/models` 404s but inference works, you will see "configured model (catalogue unverified)" — expected.
5. Add a Vercel Firewall rate-limit rule for `/api/auth-login`.
6. Only after 1–3 are green, consider the next architecture step (e.g. a single real specialist agent built on the existing orchestrator).

## Avoid repeating
Do not re-audit the discovery matrix or rewrite the gateway; extend tests instead. Do not retry `npm install` in an offline sandbox.
