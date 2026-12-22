# Phase 2.0.5 Release Report

**Date:** 2026-11-28  
**Archive:** ALLROUNDER-AI-PHASE2.0.5-COMPLETE.zip

## Starting checkpoint

- ALLROUNDER-AI-PHASE2.0.4-COMPLETE.zip
- SHA-256: `1a4454c7931e92295b5bbc9e4d7071a33a85331057d8e2a603ca93dc11f0a98f`
- Size: 110155 bytes, 62 files, integrity PASS

## Source audit findings

1. Phase 2.0.3 structured discovery (`discoverProviderStatus`) is integrated and correct.
2. Live empty intersection does not fall back to stale configured models.
3. Offline allowlist is labeled and lower priority than live catalogue.
4. **Defect fixed:** Treating every `http_403` as provider-wide was too aggressive. A 403 can be model-specific. Refined so only `http_401` triggers provider-wide skip; 403 allows other models on the same provider within the attempt budget.
5. Manual mode never switches providers (unchanged, verified by structure).
6. Gateway remains opt-in via `ENABLE_VERCEL_AI_GATEWAY === 'true'`.

## Corrections in 2.0.5

| File | Change |
|------|--------|
| `api/_lib/gateway.js` | `isProviderWideFailure` returns true only for `http_401` |
| `test/gateway.test.js` | Updated classification test |

## Tests

- Command: `node --test`
- Result: **67 passed, 0 failed**

## Build

- npm install / Vite production build: **BLOCKED** in this environment (install hangs)
- Prefer Vercel Preview build on existing project

## Security

- No secrets in source
- Gateway opt-in preserved
- HMAC auth, same-origin, body limits unchanged
- Sanitized diagnostics

## Live inference / Preview / QA

- Live inference: NOT TESTED (no credentials)
- Preview: NOT CREATED (no Vercel connector access)
- Browser/tablet QA: NOT STARTED
- Production: UNTOUCHED

## Known limitations

- Automatic chat reliability depends on free provider credentials configured on the Vercel project.
- Production Vite build not verified in packaging environment.
- No ALLROUNDER AI GitHub publication in this delivery path.
