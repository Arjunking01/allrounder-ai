# PHASE 4.2g — Reconciliation, lost-response diagnosis, reconcile pagination, live-check script (2026-12-11)

**Status: Phase 4.2 remains PARTIAL.** Evidence level: MOCKED. No live Turso / object store / provider. Not a final release.

## Baseline (verified independently)
`ALLROUNDER-AI-CONTINUATION-CHECKPOINT (10).zip` — SHA-256 `a5c0ef261586f828a81081ca3395f4f391c426d9f686c1e04afa78c8bf6d5572` (matches), 4,074,779 bytes (matches), 371 entries = 353 files + 18 dirs (matches), `unzip -t` PASS, `MANIFEST-SHA256.txt` 352/352 OK (+ the manifest itself = 353 files). Files sit at the ZIP root (no wrapper folder). No `.env`, cookies, keys, `node_modules`, `dist` or `.git`; only `.env.example`. Extracted read-only as the rollback baseline; work was done in a separate copy.

## Stage A — reconciliation of the previous session's claims
- Checkpoint (10) **contains** the 4.2g QA scaffolding: `test-support/hrana-sqlite-emulator.js`, `qa/real/storage-qa-support.mjs`, `qa/real/server.mjs` storage hooks, `qa/real/qa-storage.py` (262 lines), `StoragePanel.jsx`/`ImportRecovery.jsx`.
- It does **NOT** contain any storage-QA result file (`last-run-storage.json` absent; `qa/real/last-run*.{txt,json}` are older suites) and its docs still described 4.2f. The "128/158 → 197/200" figures therefore have **no preserved evidence**: UNVERIFIED. What the 200 checks are cannot be derived from the archive (the count is dynamic: scenarios × 3 viewports); the three failing checks cannot be identified from files. Only one failure is independently diagnosed here (lost response, below). Later fixes reported after the partial snapshot cannot be confirmed present or absent.
- Reproduced: `node --test` = **786/788** (same 2 PDF failures: `unreadable_pdf`, missing `pdfjs-dist@4.10.38`). The earlier 788/788, 36/36, 100/100, 154/154, 42/42 are NOT reproduced (need `npm ci`).

## Environment
Node v22.23.5, npm 10.9.9, Linux 6.18, Chromium 158.0.8127.107 (preinstalled), Playwright 1.63.0 (JS) . `npm ci`: **FAILED** (registry unreachable: DNS failure; npm "Exit handler never called"), leaving empty `node_modules` shells (removed). `vite`, React 18, `lucide-react`, `xlsx`, `pdfjs-dist@4.10.38` unavailable. **`npm run build`: BLOCKED. `npm audit`: BLOCKED** (previous classification — 2 high `xlsx` without fix, XLSX parsing stays disabled; 1 moderate dev-only `esbuild` — is carried forward, not re-verified). Global tools offered only React 19 / esbuild 0.28 / pdfjs 6.

## Stage B2 — lost-response diagnosis (evidence)
Experiment `docs/evidence/lost-response-experiment.json` (script `docs/evidence/lost-response-experiment.mjs`): plain `fetch` POST in an empty page; a Node server destroys the socket without any response byte (the same primitive as `res.socket.destroy()` in `qa/real/server.mjs`).
- Reused keep-alive connection: **server saw 2 POSTs** (different source ports); Playwright reported **1** request event, no `requestfailed`; page JS received success.
- Fresh connection: identical (2 server requests, page success).
- Conclusion: the retry is made by **Chromium's network stack**, below Playwright, the app's fetch wrapper and React. No app-level retry exists. With the injector's one-shot drop (`n=1`) the replay got the real response and the UI correctly displayed the persisted outcome ("rolled back"), so the QA expectation "Nothing is claimed as recovered" was wrong for that injector: a **harness defect, not an application defect**. Not proven against the production bundle (cannot be built here); the primitive is browser-level.
- Harness fix (invariant kept, nothing weakened/skipped): drop 2 attempts (`n=2`, `reset=1`), clear afterwards, and a new check asserts the server saw 1–2 attempts. Not executed end to end (blocked).
- App invariants proven at route level with 5 new tests (`test/phase-42g-lost-response-replay.test.js`): replay after a lost rollback is an idempotent no-op (store snapshot and journal byte-identical, no duplicate rollback evidence); replayed recover changes no content or user record; a replay racing the original removes each record once; another session's replay is refused; storage failure on the replay yields an error with no result (no false success) and works after recovery. Note: a replayed recover re-saves the journal unchanged (version counter bumps) — documented, harmless.

## Stage C — regression review
- **C4 pagination (resolved, MOCKED):** the contract did NOT guarantee complete listing. Implemented the smallest compatible change: provider `list(prefix,{cursor})` returns an array (legacy = complete) or `{items,cursor}`; `ObjectBackend.listAll()` follows cursors, all-or-nothing, refusing stalled/cyclic cursors, out-of-prefix keys, malformed pages, page/object caps (`object_list_incomplete`); `ArtifactStore` metadata scans (`usage`, `cleanupMission`, `reconcile`) now page via `after` instead of `list(..,500)`, refusing a cursor-ignoring store (`artifact_list_incomplete`). **Latent defect found and fixed:** with >500 metadata rows (tombstones accumulate) live rows past the first 500 were invisible to the per-mission file/byte limits and stale uploads past 500 were never reconciled. 18 tests (`phase-42g-reconcile-pagination.test.js`) cover multiple pages, exact boundary, cursor progress/cycles/caps, duplicates, concurrent upload/delete between pages, other-owner isolation, page failure, legacy providers, page-cap-limited stores.
- C1/C2/C3: **not re-reviewed line by line this session**; their 4.2f tests (17 + 13 + 7) still pass in the full suite. No new defect claimed or excluded.

## Stage D — Turso
Emulator = real adapter SQL on local SQLite (`node:sqlite`); NOT live Turso. New owner-run script `qa/live/turso-live-check.mjs` (`npm run live:turso`): requires `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `LIVE_TURSO_CONFIRM=I_UNDERSTAND`; unique `qa-live-<random>:` prefix; checks health, idempotent migrate, create-if-absent, CAS (stale and concurrent), pagination, prefix isolation, deleteIfVersion; deletes only its own keys and asserts none remain; never prints token/URL. Verified only against the emulator (3 tests). **LIVE TESTING: BLOCKED / NOT TESTED (no credentials; none requested).**

## Browser QA
- Required production-bundle storage QA at 1280×900 / 800×1280 / 390×844: **BLOCKED / NOT RUN** (no Vite build).
- Supplementary smoke re-run on the current source: **51/51 PASS** (esbuild + React 19, only StoragePanel, real `api/missions.js`, mocked storage; 15 screenshots in `qa/storage-smoke/out`). NOT a substitute. B3/B4 items (stale healthy badge, 44px targets, keyboard, focus restore, etc.) are therefore **UNVERIFIED** this session.

## Security
Pattern scan (no gitleaks/trufflehog available): every match is a fake `sk-abcdefghijklmnop…` fixture in redaction tests; no real credentials; limitation: regex only, cannot prove absence of unusual secrets. No secrets in new files (fake tokens only).

## Tests
Full suite: **814 tests, 812 pass, 2 fail (missing `pdfjs-dist`), 0 skipped** (788 + 26 new: 18 pagination, 5 lost-response replay, 3 live-script). No test removed or weakened.

## Acceptance gate (Phase 4.2)
Baseline PASS · Env reproduction FAIL (npm ci blocked) · Full suite NOT clean (2 dep failures) · Production build BLOCKED · Review/change failure tests PASS (4.2f) · Lost response: route-level PASS, browser-level blocked · Recovery API/persistence PASS, UI production QA BLOCKED · ArtifactStore PASS (mock) · Pagination PASS (mock) · Browser QA BLOCKED · Accessibility UNVERIFIED · Security partial (audit blocked) · Docs updated · Archive see final response. **=> PARTIAL.**
