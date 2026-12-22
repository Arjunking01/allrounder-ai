# Phase 3.4 → Phase 3.5 handoff
State: v0.3.4, 306/306 tests; build and browser QA still never run because the registry has been unreachable in every environment so far.
**Phase 3.5, in order**
1. In any environment with npm registry access (a normal laptop/CI, GitHub Actions is fine): `npm ci && npm test && npm run build`. Fix whatever the real build reveals (CoreWorkspace JSX has only been parse-checked).
2. Replace the qa/ esbuild stub harness with `vite preview` + Playwright; test 1024×768, 800×1280 and 360×740 viewports: CORE routing pickers, approval cards, expiry, cancel, overflow, ≥44 px touch targets. Then physical Android tablet.
3. Owner decision on a free shared store with conditional writes; implement the adapter and pass the conformance suite in `test/phase-34.test.js`.
4. Live inference smoke test once server env vars exist.
5. Owner: optional WAF login rate limit (docs/LOGIN-RATE-LIMITING.md); provide official SheetJS CE >= 0.20.2 for verification.
Starting files: `package.json`, `src/main.jsx` (CoreWorkspace), `qa/`, `api/_lib/task-store.js`, `test/phase-34.test.js`.
