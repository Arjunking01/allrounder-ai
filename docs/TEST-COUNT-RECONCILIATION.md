# Test-count reconciliation (2026-12-10)

Method: runtime counts from `node --test` (TAP), per-file counts, and a file diff between the archives that were available. Node v22.23.5 / npm 10.9.9.

| Step | Count | How verified |
|---|---|---|
| Baseline (before 4.2c) | 662 | **Reported only.** The `(4).zip` was not available this session, so the 662 baseline and the exact modified-test diff could not be reproduced |
| After 4.2c | 701 (+39) | 24 `phase-42c-backup` + 11 `phase-42c-quota-pause` + 4 added in `phase-42-turso` (the report's breakdown). The two per-file counts (24, 11) were **re-run and match** |
| After 4.2d | 728 (+27) | File diff `__5_` vs 4.2d: **only two files added** (`phase-42d-engine-guard` 20 runtime tests, `phase-42d-backup-faults` 7). **No existing test file was modified, deleted or skipped** |
| After 4.2e | 751 (+23) | One new file: `phase-42e-artifact-object-storage` (23). No existing test modified |

- Skipped: 0. Todo: 0. Deleted: 0 (verified for 701 -> 751 by file diff; for 662 -> 701 not verifiable without the (4) archive).
- The two edited Turso assertions (before 4.2c): plain HTTP 429 used to be asserted as quota exhaustion. They now assert plain 429 = `storage_rate_limited` and a 429 whose body says the database is **blocked** = `storage_quota_exhausted` (`phase-42-turso.test.js` lines 75 and 116 and the dedicated test at line 134). This is a correction toward the official wording, not a weakening: stricter classification, same number of assertions.
- The 2 PDF failures reported in 4.2c were an incomplete install (no `pdfjs-dist`), not a regression: after `npm ci`, 701/701 passed.
- Counts alone are not proof of quality; see each phase report for what the tests cover and their MOCKED status.
| After 4.2f | 788 (+37) | Three new files: `phase-42f-engine-failure-stages` (17), `phase-42f-import-recovery` (13), `phase-42f-artifact-store-review` (7). No existing test modified, skipped or deleted. Run WITHOUT `node_modules` (no network): 786 pass, 2 fail = the same 2 PDF tests (missing `pdfjs-dist@4.10.38`); expected 788/788 after `npm ci` — unverified |
