# Phase 2.0 routing hardening — FreeLLMAPI compatibility

Date: 2026-11-17

## Changes
- Added a shared `availableModelIds` catalogue normalizer.
- Explicitly excludes catalogue entries with `available: false` (including FreeLLMAPI `no_key` models).
- Preserves compatibility with OpenAI-compatible providers that omit the `available` field.
- Applies the same model filtering to automatic chat discovery and the authenticated model-status endpoint.
- Strengthened the Vercel AI Gateway opt-in test to cover an automatically injected `VERCEL_OIDC_TOKEN`.
- Added an automatic-routing integration test proving unavailable catalogue entries are skipped and the available FreeLLMAPI model is used.

## Verification
- Node automated tests: 59 passed, 0 failed.
- `node --check` for API, local library and test JavaScript: passed.
- ZIP integrity: passed for the unmodified Phase 2.0 recovery source archive before this patch.
- Vite production build: not run successfully because dependencies are not installed (`vite: not found`).
- Browser/device QA and Vercel preview deployment: not performed.

## Verified FreeLLMAPI model IDs
These were verified by the user through actual `/v1/chat/completions` requests on 2026-11-17:
- `gpt-oss-120b`
- `qwen3.8-27b`

These are explicit FreeLLMAPI unified API IDs, not the provider-native Groq/Cloudflare IDs.
