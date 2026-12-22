# Phase 2.0.7 Verification Matrix

| Item | Expected | Actual | Status | Evidence / blocker |
|---|---|---|---|---|
| Phase 2.0.6 ZIP supplied | 115,957 B, sha 13be1e97… | Not supplied; 2.0.5 ZIP (113,248 B, sha 2c163876…) | FAIL (input) | Proceeded on 2.0.5; see release report §1 |
| Archive integrity | zip test clean | clean | PASS | `unzip -t` |
| Baseline tests | 72 | 67/67 (2.0.5) | PASS (as 2.0.5) | `npm test` before edits |
| 2.0.6 malformed-catalogue fix present | present | absent in supplied source | FAIL → fixed in 2.0.7 | D1/D2 |
| Invalid JSON / schema / empty / empty-intersection → no models | no models | no models | PASS | discovery tests |
| HTTP catalogue matrix | per policy | per policy | PASS | 10-status test set |
| Unverified fallback never labelled live | `verified:false` | yes | PASS | tests |
| Catalogue ≠ inference | `inferenceTested:false`; `inferenceVerified` only on answer | yes | PASS | models/chat tests |
| Auto routing default | auto | `useState('auto')` | PASS (code inspection) | src/main.jsx |
| Auto routing bounded, de-duplicated, tiered | ≤4, unique | yes | PASS | routing tests |
| Provider error classification | 401 skip / 403 model / 429,5xx,timeout retry | yes | PASS | routing tests |
| Malformed/empty/oversized inference | classified, fall through | yes | PASS | test |
| Manual exactness, no switch, retry | single attempt | yes | PASS | manual tests |
| Prompt/attachment preservation | identical resend; UI restores input+files | backend resend PASS; UI restore by code inspection | PASS (backend) / IMPLEMENTED, NOT VERIFIED (UI) | no browser run |
| Vercel Gateway opt-in | only `=== 'true'` | yes | PASS | test |
| Auth / origin / size limits | 401 / 403 / 413 | yes | PASS | test |
| No secrets in archive | none | none found by regex scan | PASS | grep scan |
| Full test suite | all green | 104/104 | PASS | `npm test` |
| JSX/JS syntax | no errors | 0 diagnostics; `node --check` ok | PASS (syntax only) | TypeScript transpile |
| Dependency install | success | `ENOTFOUND registry.npmjs.org` | BLOCKED | network disabled |
| Lockfile | `package-lock.json` | none | BLOCKED | needs install |
| Vite production build | `dist/` | not run | BLOCKED | needs install |
| Frontend in a real browser | works | not run | NOT TESTED | no build |
| Physical Android tablet QA | — | — | NOT TESTED | |
| Live inference / provider docs | real answer | no provider credentials or network | NOT TESTED | |
| Preview deployment | Preview only | no deploy attempted | NOT TESTED | Production untouched |
| Six specialist agents | — | not built (planner + 4 tools only) | NOT STARTED (by design) | |
