# Phase 2.0.9 Verification Matrix

| Item | Expected | Actual | Status | Evidence / blocker |
|---|---|---|---|---|
| Input hash/size | 0db5632f…, 141,994 B | identical | PASS | `sha256sum`, `stat` |
| ZIP integrity, clean extract | clean | clean | PASS | `unzip -t` |
| 129-test baseline | 129 pass | 129 pass, 0 skipped | PASS | `npm test` |
| Existing regression tests | no unexplained regressions | none; none edited | PASS | 140/140 |
| Routing / manual / auth / gateway opt-in | unchanged | unchanged, tests pass | PASS | prior test files |
| Request-contract fix (F1) | requests always within server limits | verified against real validators | PASS (logic) | chat-payload-209 |
| F1 wired into UI `send()` | works in app | wired; syntax-checked only | IMPLEMENTED, NOT VERIFIED | no browser |
| Prompt/attachment preserved when too large | error before send, inputs kept | thrown before fetch; catch restores input+files (code inspection) | IMPLEMENTED, NOT VERIFIED | no browser |
| Dependency/import consistency | none missing | none missing | PASS | dependency-consistency-209 |
| `vite.config.js` registers React plugin | registered | registered; never built | IMPLEMENTED, NOT VERIFIED | no build |
| Dependency installation | success | proxy 403 on registry (egress policy) | BLOCKED | `npm ping`, `curl -I` |
| Lockfile | genuine | none | BLOCKED | |
| Vite production build | `dist/` | not run | BLOCKED | |
| SheetJS advisories verified | authoritative | OSV + SheetJS advisory | PASS | report §4 |
| SheetJS upgrade (≥0.20.2, CDN) | upgraded + tested | not performed | BLOCKED | CDN/registry unreachable |
| Workbook tests with real library | pass | cannot run | BLOCKED | no node_modules |
| Login rate limiting options | investigated | Vercel WAF rule (Hobby: 1 rule, IP key) documented; Production-affecting, owner action | PASS (investigation) | report §5 |
| Global login rate limit active | active | not active | BLOCKED (owner action) | |
| Browser QA (all listed flows, tablet) | actual results | not run | NOT TESTED | |
| Live provider inference | real response | no credentials | NOT TESTED | |
| Preview deployment | — | not authorised/attempted | NOT TESTED | Production untouched |
| Secret scan | none | none | PASS | regex scan |
| Full suite | all green | 140/140, 0 skipped | PASS | `npm test` |
