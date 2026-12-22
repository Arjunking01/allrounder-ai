# Phase 3.7 changelog (v0.3.7)

Scope: verification and targeted remediation of the Phase 3.6 source. No new agents or features.

| File | Change | Before → After | Verification |
|---|---|---|---|
| `package.json`, `package-lock.json` | `npm version 0.3.7 --no-git-tag-version` (npm-generated, no dependency changes) | lockfile root 0.3.0 vs package 0.3.6 → both 0.3.7 | `npm ci` PASS; test `package.json and package-lock.json root metadata agree` |
| `qa/real/fixture.mjs` (new) | Isolated QA workspace fixture in the OS temp dir; marker+prefix guarded cleanup | fixture written to `qa/ws/` inside the source tree (and shipped in the 3.6 ZIP) → temp dir outside tree, removed on exit/SIGINT/SIGTERM | 5 tests in `test/phase-37.test.js`; SIGTERM/SIGINT cleanup verified (1 fixture during, 0 after) |
| `qa/real/server.mjs` | Uses the fixture; two mock providers (gateway.example, omni.example); `/__ctl` scenario controls; `/__down?on=2` (revocation writes fail too) | single provider, no controls → controllable upstream mock only | existing 36 checks + 100 extended checks PASS |
| `qa/real/qa-extended.mjs` (new), `npm run qa:real:extended` | 100 real-bundle browser checks | routing/approval/task/outage/responsive not browser-tested → tested | 100/100 PASS |
| `qa/{build,server,qa}.mjs`, `qa/ws/` | Removed | stale esbuild-based Phase 3.5 scripts with hardcoded `/home/claude/work` paths → gone | test: no legacy scripts / machine paths |
| `test/phase-36.test.js` | Version assertion now checks package/lockfile agreement instead of pinning 0.3.6 | | 333+ tests PASS |

No application source (`src/`, `api/`) was modified. No touch-target or layout defect was found, so no CSS was changed (before/after measurements: none needed; every measured control was ≥44px in both dimensions at all three viewports).
