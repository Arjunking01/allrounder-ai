# Phase 4.1.1 Checkpoint Report (2026-12-08)

Baseline: ALLROUNDER-AI-PHASE4_1-F1-UI-CHECKPOINT.zip (669,453 bytes, SHA-256 fd2b23ec...686a). Size, hash, ZIP integrity, 272 entries and the 258-file SHA256-MANIFEST-4.1 all verified.

## Verified (real runs, Node v22.23.5, npm 10.9.9, pinned pdfjs-dist@4.10.38)
- `npm ci`: OK (network available).
- `npm test` on the unmodified baseline: **627/627 pass, 0 fail**. The earlier "625/627 with two PDF failures" is NOT reproduced here; the 626 figure in the 4.1 release doc was stale. Cause of the earlier PDF failures is undiagnosed (likely a different runtime/dependency version); not reproduced, so not "fixed".
- `npm run build` (Vite): OK, 715 kB JS (232 kB gzip), chunk-size and mixed static/dynamic import warnings only.
- `npm audit`: 3 vulnerabilities, NOT resolved: esbuild<=0.24.2 via vite (dev-server only, moderate; fix needs vite 8 major upgrade, not applied); xlsx (high, prototype pollution + ReDoS, no fix on npm). Keep XLSX restrictions in place.

## Changed in 4.1.1
- 4.1.1E: run/mission linkage no longer swallows errors. `syncLink` retries once, then returns a visible `linkWarning` in the API response; new `run_reconcile` action rebuilds missing links from persisted runs (run record stays authoritative; mission completion rules untouched). Client: `runApi.reconcile`. Tests: test/phase-4-1-1-linkage.test.js. Full suite after change: **632/632**.

## NOT done (honest status)
- 4.1.1B real-browser QA of RunPanel: NOT DONE. 4.1.1C UI usability (accessible cancel dialog replacing window.confirm, tablet layout): NOT DONE. The UI does not yet display `linkWarning`.
- 4.1.1D notifications QA: NOT DONE. Not a push system.
- Phase 4.2 (Upstash live validation, object-storage adapter), 4.3 sandbox (project tests/builds remain BLOCKED), 4.4, E (companion result return), F3, F4, G (PWA), H certification: NOT STARTED.
- No external resources were created. FreeLLMAPI, Upstash and sandbox are untested live.

## Next continuation point
1. Show `linkWarning` + a "repair link" button in src/RunPanel.jsx; replace window.confirm with the app dialog.
2. Real-browser QA (qa/real) of the run flow against a mock provider.
3. Notifications QA; then Phase 4.2.
