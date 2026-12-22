# Phase 2.0.3 — Routing Root-Cause Repair

**Date:** 2026-11-28

## Root cause (evidence-based)

Automatic chat failures observed as:
- `http_403` from Vercel model IDs
- `network` from FreeLLMAPI
- "All eligible model attempts failed"

Code-level causes addressed:

1. **Catalogue vs allowlist conflation** — When live `/models` was reachable but returned no intersecting models, the router still fell back to the full configured allowlist. That treated stale/invalid model IDs as eligible.
2. **No provider-wide failure short-circuit** — A 401/403 from one model on a provider still spent further attempts on the same provider.
3. **Ranking** — Offline allowlist providers were treated equally with live-discovered ones.

Environment causes (cannot be fixed in source alone):

- Missing or invalid FreeLLMAPI / OmniRoute credentials on the deployment.
- `ENABLE_VERCEL_AI_GATEWAY=true` with a gateway that returns 403 for the requested models.
- Network isolation of free providers from the serverless region.

## Changes in this phase

### api/_lib/gateway.js
- Added `discoverProviderStatus()` returning explicit fields:
  - `models`, `source`, `catalogReachable`, `catalogParsed`, `usedLiveCatalogue`
- Sources: `live_intersect_allowlist`, `live_catalogue`, `live_empty_intersection`, `configured_allowlist_offline`, `none`
- When live catalogue is reachable but intersection is empty → return no models (do not invent from stale config).
- When catalogue is unreachable → conservative offline allowlist fallback, labeled as such.
- Added `isProviderWideFailure()` (401/403) and `isRetryableFailure()`.

### api/chat.js
- Auto mode uses structured discovery status.
- Ranking: live-catalogue providers first, then any with models, then priority.
- After a 401/403 on a provider, remaining attempts for that provider are skipped.
- Manual mode still never switches providers.

### api/models.js
- Uses `discoverProviderStatus` so the UI can distinguish catalogue reachability from inference.

## Tests
- Baseline 65 + 2 new = **67 passed, 0 failed**.

## Build
- `npm install` / Vite production build not completed in this packaging environment (install hangs). Prefer the existing Vercel project Preview build.

## GitHub
- No ALLROUNDER AI GitHub repository is used for delivery. Source is delivered only as the ZIP.

## Next owner steps
1. Configure free provider env vars on the existing Vercel project.
2. Keep `ENABLE_VERCEL_AI_GATEWAY=false` unless intentionally using it.
3. Deploy this source as Preview only.
4. Test automatic chat with no manual model selected.
