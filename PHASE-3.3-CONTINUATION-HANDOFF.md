# Phase 3.3 → next continuation handoff

**State:** v0.3.3, 285/285 tests. Build and browser QA never ran (registry unreachable). Production untouched; no deployment made.

**Next phase (3.4) — in order**
1. In an environment with registry access: `npm ci && npm test && npm run build`; then run the real-bundle browser QA (qa/ harness is an esbuild stub — replace it with `vite preview` + Playwright) on a tablet-width viewport; then physical Android tablet QA.
2. Owner decision on a shared atomic store (free tier, owner-approved). Implement the 4-method adapter in `api/_lib/task-store.js` (`sharedAcrossInstances: true`); then global idempotency, single-use approvals and logout revocation become real. Add adapter conformance tests (reuse the multi-process tests in `test/file-adapter-33.test.js` as a model).
3. Live inference smoke test once server-side provider env vars exist (do not paste keys into chat).
4. Owner: optional Vercel WAF rate-limit rule for `POST /api/auth-login` (docs/LOGIN-RATE-LIMITING.md).
5. Verify official SheetJS CE >= 0.20.2 before re-enabling workbook reading or starting Data & Excel.

**Starting files:** `api/_lib/task-store.js`, `api/_lib/auth.js`, `api/_lib/request.js`, `api/_lib/core-runner.js` (`expirePendingApprovals`), `api/core-task.js`, `api/core-action.js`, `src/main.jsx` (`CoreWorkspace`), `src/lib/core-client.js`, `test/file-adapter-33.test.js`, `test/phase-33.test.js`.

**Gotchas:** `node --test` treats every `.js` under a `test/` directory as a test; helpers live in `test-support/`. Agent failures inside a task surface as a `failed` task with per-agent errors (HTTP 200), not HTTP errors, except the manual-routing pre-check.
