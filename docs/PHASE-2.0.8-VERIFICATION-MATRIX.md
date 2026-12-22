# Phase 2.0.8 Verification Matrix

| Item | Expected | Actual | Status | Evidence / blocker |
|---|---|---|---|---|
| 2.0.7 ZIP hash | 9eb91812… | identical, 130,535 B | PASS | `sha256sum`, `stat` |
| ZIP integrity / extract | clean | clean | PASS | `unzip -t` |
| 104-test baseline | 104 pass | 104 pass | PASS | `npm test` |
| 2.0.6 inherited? | no | no; 2.0.7 independent implementation | PASS (documented) | source + report §1 |
| Catalogue matrix (all statuses, network, timeout, JSON, schema, oversize, empty, intersection) | per policy | per policy, candidate lists asserted | PASS | test/discovery-routing-207 |
| Provider-specific catalogue semantics (404/405/501/429 meaning) | documented per provider | not verifiable offline; conservative policy | NOT TESTED | no provider docs/credentials |
| 4-attempt cap = inference calls per request | unambiguous | yes (E1 fixed) | PASS | hardening-208 tests |
| Interleaving, dedupe, verified-first | yes | yes | PASS | tests |
| 401/402 provider exclusion; 403 model-scoped | yes | yes | PASS | tests |
| Timeout / 429 / empty / malformed handling | classified, bounded | yes | PASS | tests |
| Manual mode, 10 error categories | single exact call | yes | PASS | tests |
| Session 401 vs provider 401 | distinct | `session_required` vs 502 | PASS | tests; frontend by code inspection |
| Frontend send guard / restoration / labels | works | code present, syntax-checked | IMPLEMENTED, NOT VERIFIED | no browser |
| Settings shows backend status | yes | `describeProvider` from API fields | PASS (unit) / NOT TESTED (UI) | provider-status.test |
| Login hardening | digest compare, generic 401, delay | yes | PASS | tests |
| Global login rate limit | durable limiter | none possible in architecture | BLOCKED (documented) | report §5 |
| SheetJS advisories | investigated | CVE-2023-30533, CVE-2024-22363; reachable; not upgraded | PASS (investigation) / BLOCKED (upgrade) | report §6 |
| Workbook import/export tests with real SheetJS | pass | cannot run | BLOCKED | no node_modules |
| Gateway opt-in | exact 'true' | yes | PASS | tests |
| Dependency install / lockfile | success | ENOTFOUND registry | BLOCKED | no network |
| Vite production build | `dist/` | not run | BLOCKED | |
| Full suite | all green | 129/129, 0 skipped | PASS | `npm test` |
| Secrets in archive | none | none (pattern scan) | PASS | grep |
| Preview deploy, live inference, tablet QA | — | not attempted | NOT TESTED | Production untouched |
