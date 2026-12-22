# Phase 2.0.5 Verification Matrix

| Item | Expected | Actual | Status | Evidence |
|------|----------|--------|--------|----------|
| Archive 2.0.4 hash | matches report | 1a4454c7… | PASS | sha256sum |
| Archive integrity | unzip -t clean | clean | PASS | unzip -t |
| File count | 62 | 62 | PASS | unzip -l |
| discoverProviderStatus | present | present | PASS | source |
| Live empty intersection | no stale fallback | enforced | PASS | gateway.js |
| Offline allowlist label | explicit | configured_allowlist_offline | PASS | gateway.js |
| 401 provider-wide skip | yes | yes | PASS | isProviderWideFailure |
| 403 not provider-wide | model-scoped | model-scoped | PASS | refined 2.0.5 |
| Manual mode no switch | never switches | structure confirms | PASS | chat.js |
| Gateway opt-in | ENABLE_VERCEL_AI_GATEWAY=true | enforced | PASS | getProviders |
| Automated tests | all pass | 67/67 | PASS | node --test |
| Production build | succeeds | not run | BLOCKED | npm hang |
| Live inference | real response | not attempted | NOT TESTED | no credentials |
| Preview deploy | READY | not created | BLOCKED | no Vercel access |
| Browser QA | pass | not run | NOT TESTED | — |
| Tablet QA | pass | not run | NOT TESTED | — |
| Production | untouched | untouched | PASS | no deploy |
