# Phase 3.6 → 3.7 handoff
Start from this ZIP (v0.3.6). Do first, in an environment with registry access and Chromium:
1. `npm ci`, `npm test`, `npm run build`, `npm audit` — record exact output.
2. Real-bundle QA per `qa/real/README.md`; fix any 44 px or overflow findings caused by the Phase 3.6 CSS block (`src/style.css`, end of file).
3. Extend `qa/real/qa.mjs` with the untested scenarios (manual provider/model selectors, catalogue loading/error/refresh, approval expiry/reject/cancel, result rendering, empty history).
4. Official SheetJS CE >= 0.20.2: obtain from the official SheetJS distribution, verify integrity, install genuinely (lockfile), then test malformed/oversized/odd-ZIP workbooks before re-enabling anything. Until then workbook reading stays disabled.
Do not touch Production. Lockfile root version is stale (0.3.0) — fix via a genuine `npm install`, not by hand.
