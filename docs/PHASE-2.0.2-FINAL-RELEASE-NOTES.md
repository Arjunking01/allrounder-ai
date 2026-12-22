# ALLROUNDER AI — Phase 2.0.2 Final Release Notes

**Version:** 0.2.2  
**Date:** 2026-11-28  
**Archive:** ALLROUNDER-AI-FINAL-COMPLETE.zip

## What this package contains

- Complete source tree (api/, src/, test/, docs/, public/, package.json, vercel.json, index.html)
- Routing reliability (explicit Gateway opt-in, model allowlist intersection, available:false exclusion, round-robin attempts ≤ 4)
- Automatic mode ranking improvement (prefer providers that returned models)
- Authentication (HMAC-SHA256, timingSafeEqual, HttpOnly cookies, fail-closed)
- Request validation (same-origin + body size limits)
- Existing specialist scaffolding (orchestrator, tool-engine, missions, agent planner)
- 65 automated tests — all passing
- Configuration templates without secrets (.env.example only)

## Critical routing behaviour

- Default mode is **auto**. Manual selection is optional.
- Auto mode discovers providers → intersects with configured allowlists → ranks providers that have models → builds ≤ 4 attempts → falls back on retryable failures.
- Vercel AI Gateway is disabled unless `ENABLE_VERCEL_AI_GATEWAY=true`.
- Free-first providers (FreeLLMAPI, OmniRoute, custom) are preferred by priority.

## Known remaining limitations

- Real inference depends on server-side credentials (FREELLMAPI_* / OMNIROUTE_* / etc.) configured in the Vercel project. This archive contains no keys.
- Vite production build was not re-verified in the packaging environment (prefer Vercel Preview build).
- GitHub write access was blocked by the Grok GitHub App installation (Contents still read-only). Publication must be done by the owner or after the App grants write.
- Vercel connector was unavailable in the packaging environment; Preview deployment must be created from the existing project by the owner.
- Specialist agents are present as modular scaffolding (orchestrator + tool registry + planner). Full CORE orchestration and all six production agents remain future work (P3+).

## Owner next steps

1. Configure free provider environment variables on the existing Vercel project `allrounder-ai-phase1-1`.
2. Keep `ENABLE_VERCEL_AI_GATEWAY=false` unless the Vercel gateway is intentionally used.
3. Deploy this source as a **Preview** only (never Production until verified).
4. Test automatic chat (no manual model selected).
5. When ready, grant the Grok GitHub App **Contents: Read and write** for `Arjunking01/allrounder-ai` and publish branch `phase-2.0.2-certification`.

## Production protection

Production deployment, domain and environment variables must remain untouched until the owner explicitly promotes a verified Preview.
