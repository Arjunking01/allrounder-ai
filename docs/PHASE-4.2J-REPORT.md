# Phase 4.2j — Security remediation, QA hardening (2026-12-11)

**Phase 4.2: PARTIAL. Phase 4.3 NOT started.** Truth labels: PRODUCTION-BUNDLE TESTED = real Vite bundle + real api handlers; Turso is an EMULATOR (not live).

## Starting source
`ALLROUNDER-AI-CONTINUATION-CHECKPOINT.zip` (uploaded as `...__14_.zip`): 9,883,211 bytes, SHA-256 `c2294650d2c0baa0b02907268282b3a7bd77a103e86b1b3b981cd4f7c996d626` — matches the expected 4.2i archive. ZIP test PASS; manifest 426/426 PASS, no unlisted/missing files. Baseline reproduced: npm ci PASS, 826/826, build PASS, audit 3 advisories (1 moderate, 2 high).

## Changes
1. **xlsx removed** (GHSA-4r6h-8v6p-xvw6 prototype pollution, GHSA-5pgg-2g8v-p4x9 ReDoS; both parse-path). It was imported only for export in `src/main.jsx`. Replaced by `src/lib/workbook-writer.js` (write-only, deterministic, formulas never emitted, XML-illegal chars stripped, Excel limits enforced). Lockfile: xlsx + 8 transitive deps removed, nothing else. Reading stays disabled (`WORKBOOK_READING.enabled=false`, `WORKBOOK_PARSER=null`). Option A chosen (deterministic implementation) after Option B/C were judged worse: dropping XLSX export would break a user feature; keeping the package leaves a high advisory in the production bundle. Bundle 732 kB -> 308 kB.
2. **Vite ^5.4.14 -> ^6.4.6** (esbuild 0.21.5 -> 0.25.12; adds fdir, picomatch, tinyglobby). Audit DB now lists 9 vite advisories (1 high) beside the esbuild one — all dev-server / Windows launch-editor paths, never shipped in `dist/`. 6.4.4+ fixes them; engines range equals Vite 5's; plugin-react 4.7 supports Vite 6. Not the 5->8 jump. Verified by full tests, build, and production-bundle QA.
3. **QA harness**: +7 checks per viewport (tampered and foreign-owner bundles POSTed directly to the server confirm endpoint: 400, nothing written, no journal; no record from tampered bundle; server-side attempt count 1 for double activation; conflict end-state + needsAttention). Negative controls prove the checks can fail.
4. **Conflict assertion**: old clause (non-"rolled back") had no basis in the state machine (`store-backup.js` skips `conflict` ops as "not ours to undo"). Invariants kept (other writer's data untouched, needsAttention true); semantics pinned in `test/phase-42j-conflict-rollback-status.test.js`. Asymmetry vs `changedSince` (-> `rollback_incomplete`) noted as an owner design question; implementation unchanged.
5. New `qa/real/qa-focus-agent-form.py`.

## Results
| Item | Result | Label |
|---|---|---|
| npm ci (clean) | PASS, 71 packages, 0 vulnerabilities | — |
| npm test | PASS 836/836 | MOCKED/EMULATED |
| npm run build | PASS (Vite 6.4.6) | — |
| npm audit | PASS 0 vulnerabilities (xlsx x2 RESOLVED by removal; esbuild/vite RESOLVED by upgrade) | — |
| Storage QA, 3 viewports | PASS 221/221 | PRODUCTION-BUNDLE TESTED, emulated Turso |
| QA negative control (tamper/owner/conflict mutated) | 203/221 (18 expected failures) | |
| Agent-form focus QA | PASS 9/9; negative control FAILS 6 as expected | PRODUCTION-BUNDLE TESTED |
| Lost response | app 1 request, browser saw failure, server 3 attempts (original + 2 Chromium transport replays), state `rolled_back`; idempotent | |
| Double activation | UI 1 request, server 1 attempt | |
| Live Turso | BLOCKED / NOT TESTED (`npm run live:turso`: "NOT RUN", no env, nothing contacted) | |
| Object storage | NOT TESTED; no provider. `artifactBackendFromEnv`: object/OBJECT/s3/memory/objectx all throw `artifact_backend_unavailable` 503; unset/""/local = explicit local-only | EXECUTED locally |
Raw evidence: `docs/evidence/*4.2j*`.

## Documentation correction
Three server attempts are **transport-level replays** of **one application-level request**; the app has no retry loop (`call()` is a single fetch).

## C2 / C3 (bounded, NOT exhaustive)
Inspected: `store-backup.js` (validateImport, importMetadata, recover, rollbackImport, list/preview), `storage-actions.js`, `artifact-backends.js`, `artifact-store.js` (ownership via `meta()` owner check -> not_found; checksum before/after write and on read; path-escape guard; owner-hashed object keys), plus existing tests and 3-viewport browser evidence. No new defect. Not a line-by-line audit of the full lifecycle; remains open.

## Phase 4.2 closure checklist (criteria as documented: ledger "acceptance gate" + 4.2i open items; none invented)
| Item | Status |
|---|---|
| Production build + production-bundle browser QA reproduced | MET (emulated Turso) |
| Security audit clean | MET (0 advisories) |
| Live Turso validation | NOT MET — owner-controlled prerequisite |
| Object-storage provider decision (fail-closed preserved) | OPEN — owner decision |
| Exhaustive C2/C3 review | NOT MET |
| Excel-application check of exported workbook | NOT TESTED (optional) |
Outcome: **PARTIAL**.

## Owner actions
1. Run `npm run live:turso` with your own disposable Turso env (never paste secrets in chat).
2. Choose object storage or accept fail-closed for closure.
3. Accept/decline the xlsx removal and Vite 6 upgrade (rollback = previous checkpoint archive).
4. Decide whether conflict-op rollback should end `rollback_incomplete`.

## Next single priority
Exhaustive C2/C3 line-by-line review, then owner-run live Turso; only then close 4.2.
