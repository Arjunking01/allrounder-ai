# Phase 2.0.8 Continuation Handoff

## Architecture
Vite/React SPA + Vercel serverless API. `/api/chat`: auth → validate → discover (parallel, one `/models` per provider) → `buildProviderAttempts` (verified first, interleaved, deduped, pool 12) → up to **4 inference calls** → validated response with actual provider/model + verification flags. Manual mode = one exact call. Planner (`api/agent-plan.js`) shares discovery. Only a bounded planner, approval-gated orchestrator and 4 deterministic tools exist (no specialist agents).

## Source state
2.0.7 + 2.0.8 changes: attempt accounting fix (`api/chat.js`), `session_required` code (`api/_lib/auth.js`), digest login + failure delay (`api/auth-login.js`), frontend 401 handling (`src/main.jsx`), 25 tests, docs. 129/129 tests. Not build-certified.

## Important files
`api/_lib/gateway.js` (`catalogueFallbackPolicy`, `discoverProviderStatus`, `buildProviderAttempts`), `api/chat.js` (`MAX_ATTEMPTS`, `MAX_CANDIDATES`), `test/discovery-routing-207.test.js`, `test/hardening-208.test.js`, `docs/PHASE-2.0.8-*.md`.

## Unverified features
Whole frontend in a browser (send guard, restoration, labels, Settings), real provider behaviour, `Secure` cookies on Vercel, SheetJS import/export.

## Blockers
No lockfile/build (registry unreachable here); SheetJS advisories open; no global login rate limit; no live inference/Preview.

## Exact next steps
1. Networked machine: `npm install && npm test` (expect 129) `&& npm run build`; commit `package-lock.json` alone.
2. Decide SheetJS: install a patched release from `cdn.sheetjs.com` (≥0.20.2), regenerate lockfile, then add real import/export/malformed/oversize tests (needs node_modules) before committing.
3. Preview env only: set `APP_PASSWORD`, `SESSION_SECRET`, provider vars; keep `ENABLE_VERCEL_AI_GATEWAY=false`; deploy Preview; check Settings and an auto prompt; confirm provider/model footer.
4. Add a Vercel Firewall rate-limit rule for `/api/auth-login`.
5. Only then consider a first real specialist agent.

## Do not repeat
Do not re-derive the matrix or retry offline installs; extend tests.
