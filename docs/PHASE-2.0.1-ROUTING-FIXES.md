# ALLROUNDER AI Phase 2.0.1 — routing reliability patch

Date: 2026-11-17

## Baseline and provenance
- Based on the retained `ALLROUNDER-AI-Phase2.0-Routing-Hardened.zip` archive.
- The archive is a Phase 2.0 recovery candidate reconstructed from the available Phase 1.9 source; it is not the historical Production source and is not a byte-for-byte recovery of commit `9a1ed80`.
- This patch is a separate local candidate. It has not been deployed and does not modify the existing Production deployment or Vercel environment variables.

## Changes
1. Configured model IDs are now intersected with a successful live `/models` catalogue. Entries explicitly marked `available: false` are excluded.
2. If catalogue discovery fails or returns an incompatible response, an explicit server-side model list remains a fallback; the status endpoint reports catalogue reachability separately from inference.
3. Automatic chat and AI-planner attempts now rotate across providers by model rank, so a provider with several model IDs cannot consume the entire fallback budget before the next provider is tried.
4. Manual chat requests must select a model present in the provider's available catalogue or configured allowlist.
5. Settings now states catalogue reachability and explicitly says inference has not been tested.
6. The chat attachment input resets after selection so the same file can be selected again.
7. AI-assisted planning now rejects inputs above its 30,000-character server limit before making a network request.

## Verification performed
- `npm test`: 65 passed, 0 failed.
- `node --check` across API, local library and test JavaScript: passed.
- TypeScript `transpileModule` JSX parse of `src/main.jsx`: 0 diagnostics.
- JSON parsing for `package.json`, `vercel.json`, and PWA manifest: passed.
- Vite production build: blocked; `npm install --offline` could not find `@vitejs/plugin-react` in the local npm cache, and network installation has not been performed.
- Browser/Android visual QA: not performed.
- Live provider inference: not performed.
- Vercel deployment: not performed.

## Remaining release gates
- Install dependencies and run a clean Vite production build.
- Test on the target Android tablet and desktop browser, including sign-in, chat, attachment retry/reselection, settings, workbook import/export round-trip and Mission Control.
- Add edge-level login rate limiting / Firewall protection before public exposure.
- Verify authorized FreeLLMAPI and/or OmniRoute live inference, including real fallback, latency and quota behavior.
- Keep Production source and this recovery candidate separate until a safe source-of-truth migration is explicitly chosen.
