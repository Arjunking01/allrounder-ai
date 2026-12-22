# Phase 2.0.9 Continuation Handoff

## Source state
Phase 2.0.8 (verified, 129 tests) + 2.0.9: `src/lib/chat-payload.js` (+ wiring in `src/main.jsx` `send`), `vite.config.js`, 11 new tests, docs. 140/140 tests. **Not build-certified**: no lockfile, no Vite build, `xlsx@0.18.5` unpatched.

## Architecture (unchanged)
SPA → `/api/chat` (auth → validate → discover → verified-first, interleaved, deduped candidates → ≤4 inference calls → validated reply). Manual = one exact call. Client now shapes the request with `buildChatPayload` so it can never violate the server contract (limits mirrored in `CHAT_CONTRACT`; if server limits change, change both).

## Important files
`src/lib/chat-payload.js`, `api/_lib/gateway.js` (`validateChatInput`, `catalogueFallbackPolicy`), `api/chat.js`, `api/auth-login.js`, `vite.config.js`, tests `chat-payload-209`, `dependency-consistency-209`, `discovery-routing-207`, `hardening-208`.

## Unverified
Entire UI in a browser; `vite build`; `vite.config.js`; real SheetJS import/export; any live provider.

## Next smallest useful step (owner, networked machine)
1. `npm install` → `npm test` (expect 140) → `npm run build`. If the build fails, fix only what it reports (first suspect: `vite.config.js`). Commit `package-lock.json` alone.
2. Replace `xlsx` with the SheetJS CDN tarball (≥0.20.2, version from SheetJS docs), reinstall, add real-library workbook tests (round trip/malformed/oversize/zip-bomb/template), commit.
3. Preview only: set env vars, deploy, run the browser QA list in the verification matrix, one real auto-mode prompt.
4. Decide on the Vercel WAF rate-limit rule for `/api/auth-login` (Production-affecting; Hobby allows 1 rule; review pricing dialog; start with Log).
Then, and only then, start CORE/agent work.

## Do not repeat
Do not re-derive routing/matrix decisions; do not retry installs inside the sandbox (egress denied by policy).
