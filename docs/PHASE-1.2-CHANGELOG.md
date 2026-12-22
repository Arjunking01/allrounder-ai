# Phase 1.2 — Safety, routing and API reliability update

Date: 2026-11-15

## Changed
- Disabled implicit Vercel AI Gateway discovery/usage. It now requires `ENABLE_VERCEL_AI_GATEWAY=true`, including when a Vercel OIDC token is present.
- Updated sample provider priorities so FreeLLMAPI and OmniRoute precede the optional Vercel gateway.
- Added the ALLROUNDER CORE architecture and phased delivery roadmap.
- Updated setup and limitations documentation.

## Verification
- Original ZIP integrity: passed (25 entries).
- `node --check` passed for all API JavaScript modules after edits.
- Full Vite production build: NOT VERIFIED. Dependency installation timed out in this environment; no successful build is claimed.
- Provider inference: NOT VERIFIED. No provider credentials or live endpoints were exercised.
- Deployment: NOT performed. Existing production deployment was left unchanged.

## Important
This is a complete source snapshot based on the supplied Phase 1 ZIP with the changes above. It is not the finished multi-agent product and is not certified production-ready.


## Phase 1.2 — routing and API hardening
- Centralised provider configuration and URL validation in `api/_lib/gateway.js`.
- Kept Vercel AI Gateway explicitly opt-in, and bounded provider/model catalogues.
- Added validation for message roles, count, per-message and aggregate text size, routing mode and temperature.
- Reduced auto-routing to at most four inference attempts and bounded each inference timeout to 3–15 seconds. Model discovery is parallel and separately bounded.
- Sanitised failure diagnostics: provider response bodies, raw error messages and credentials are not returned to the browser.
- Provider status distinguishes catalogue reachability from actual inference; `inferenceTested` remains false until a real generation request is performed.
- Hardened signed session token parsing and added no-store headers to private API responses.
- Added dependency-free Node tests for routing configuration, validation, timeout bounds and authentication.

## Phase 1.2 verification
- `node --test`: PASS, 10 tests, including mocked API-handler tests.
- `node --check` for all API modules: PASS.
- Vite production build: NOT VERIFIED; dependencies are not installed in this environment.
- Live provider inference and deployment: NOT PERFORMED.
