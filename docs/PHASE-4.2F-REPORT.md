> **Superseded in part by `docs/PHASE-4.2G-REPORT.md` (2026-12-11):** the reconcile-pagination limitation below is resolved (MOCKED); build/browser QA remain BLOCKED.

# PHASE 4.2f — Engine failure-stage tests, interrupted-import recovery, ArtifactStore review (2026-12-10)

**Status: Phase 4.2 remains PARTIAL.** Evidence level: MOCKED storage and gateway. No live Turso, no live object store, no live provider.

## Baseline
`ALLROUNDER-AI-CONTINUATION-CHECKPOINT (7).zip` — SHA-256 `4d7d74d89212a07ea449f4f5758cc9e23700a2eb56c554c9e54842763016df7e`, 2,404,979 bytes, 338 entries (323 files + 15 dirs), ZIP integrity PASS, manifest 322/322 hashes PASS. Extracted read-only as the rollback baseline; all work was done in a separate copy.

## What this session could and could not reproduce (environment)
The sandbox had **no network** (`npm ci` refused), so `node_modules` was empty: no `vite`, `pdfjs-dist@4.10.38`, `xlsx`, `react` 18, `lucide-react`.
- Baseline suite without dependencies: **749/751**; the 2 failures are the PDF tests that need `pdfjs-dist@4.10.38` (missing dependency, not a source defect). The previously reported 751/751 is therefore **not reproduced here** (Claude-reported, still unreproduced).
- **Production build (`vite build`): BLOCKED / NOT RUN.** No lint/typecheck script exists.
- Node v22.23.5 / npm 10.9.9 (match the previous report). `npm audit`/secret scan: see "Security".

## Source changes (defects found by the new tests)
1. **Quota failure hidden behind `edit_outcome_uncertain`** (`api/missions.js`, `api/_lib/engine-guard.js`). When storage quota hit while *finalising* an edit batch (files already written), the route returned a generic 500; no mission pause, no quota report. Now `quotaCauseOf()` finds the quota cause, the response is `storage_quota_exhausted` (503, retry:false) with `uncertainSideEffect:true`, `uncertainNote` and `underlyingCode`, and the mission pause is attempted with the usual truthful `persisted` flag. The batch stays `pending`/uncertain, the run is not marked applied, retries are refused (`batch_uncertain`).
2. **Run stranded after a lost response** (`api/_lib/change-control.js`). If the finalise commit succeeded but its response was lost, a fresh preview+apply returned a no-op with no batch id, so the run never completed. The no-op path now returns the STORED `applied` batch for the same plan/contents, so the run settles without rewriting files or duplicating edit evidence. Only an `applied` record counts; pending/uncertain batches are never inferred from file contents.
3. **ArtifactStore object contract** (`api/_lib/artifact-store.js`, `artifact-backends.js`, `release-packager.js`, `api/missions.js`):
   - a late upload finish could flip a *deleted* row back to `stored` (resurrection) — now only an `uploading` row can become `stored`; a deleted/failed row cancels the upload and cleans the object; `markFailed` never overwrites a tombstone;
   - `reconcile({deleteOrphans:true})` could delete the bytes of a concurrent new upload (its row appeared after reconcile's snapshot) — orphans are now re-checked against a fresh metadata read (a row is always written before its bytes);
   - `markProcessed` accepted `uploading`/`failed` rows — now requires `stored`/`processed`;
   - object keys accepted arbitrary mission/blob ids — now validated (`invalid_object_key`);
   - a duplicate of an in-flight upload returned `status:'uploading'` without the `inProgress` flag, and `store_input` / release packaging then recorded it as stored/verified — now `409 upload_in_progress` / `artifact_not_confirmed`.
4. **Interrupted-import recovery (new)**: `store-backup.js` `listImportJournals`, `previewImportRecovery` (read-only), `verifyJournalStatus`; `storage-actions.js` `GET ?storage_journals=1`, `storage_import_recover_preview`, and `persisted` on `storage_import_recover` / `storage_import_rollback`; `src/ImportRecovery.jsx` (+ view-model in `src/lib/mission-client.js`) mounted inside `StoragePanel`. Rollback still needs `confirm:true` and an accessible confirm dialog. Reconcile only rewrites the journal (not user data) and needs no confirm.

## Tests (all MOCKED)
New: 37 tests in three files. Suite with dependencies unavailable: **788 tests, 786 pass, 2 fail (the same 2 PDF environment failures), 0 skipped.** No existing test was modified or removed.
- `phase-42f-engine-failure-stages.test.js` (17): through the real `/api/missions` route + production `guardAdapter`/`StorageGuard`, real engine/orchestrator/change-control on a temp filesystem; mocked gateway counts reviewer/worker calls. Covers quota before reviewer call, after reviewer answer (verdict lost), pause-write failure (`persisted:false`), 429/timeout/auth/unavailable/corrupt ≠ quota (5 cases), ownership, apply before/at-pending/at-finalise, lost response after commit, ordinary errors, record_review, apply_edits + revert. Run against the **unfixed baseline** it fails 3 of 17 (defects 1 and 2), as intended.
- `phase-42f-import-recovery.test.js` (13): none/one/ambiguous/success/conflict/duplicate+concurrent/unauthorised/persistence failure (plain and lost-response)/final-save lost/quota/live lease/reload; view-model wording.
- `phase-42f-artifact-store-review.test.js` (7): the ArtifactStore races above; 6 of 7 fail on the unfixed code.
Support: `test-support/fault-adapter.js` (fault injector with `skip`, `times`, `applyThenFail`).

## Engine behaviour that is documented, not changed
- A lost reviewer verdict (quota while persisting it) is **re-requested once** after resume: one extra read-only provider call, no project side effect, exactly one stored review. Not "no duplicate provider call" in the strict sense; it is a cost, not a side effect.
- Halt is **process-local**; the pause is durable only when `pause.persisted === true`. No globally coordinated halt exists without shared durable infrastructure.
- Recovery is write-ahead journal + read-based reconciliation, **not atomic**.

## Browser QA
- **Required full-stack QA on the production build: BLOCKED / NOT TESTED** (no `vite`, no React 18).
- **Supplementary smoke (PASS 51/51)**: `npm run qa:storage-smoke` (`qa/storage-smoke/`, results in `qa/storage-smoke/out/results.json`, 15 screenshots). Real Chromium 158 via Playwright; the real `api/missions.js` handler; MOCKED storage; but the UI was bundled with **esbuild + React 19**, not the Vite production bundle with React 18, and only `StoragePanel` (no app shell). Viewports 1280×900, 800×1280, 390×844. Per viewport: list of interrupted import, no overflow, ≥44 px controls, preview focus, double-click idempotency, reconcile → "Saved", reload shows stored truth, rollback dialog (accessible name, safe default focus, trap, Escape/restore, fits viewport), injected quota error shown once with no success claim, rollback after recovery, no secrets in DOM/API, no unexpected console errors (excluded: sandbox-blocked Google Fonts fetch; the injected 503). It found and fixed: duplicate error alerts, checkbox rendering.
- Not covered by any browser run: storage status badge states, export/download, import file validation/confirm, unauthorised UI states, keyboard-only pass over the whole panel, other-owner UI. (API behaviour for these is covered by earlier MOCKED node tests.)

## Security
`npm audit` could not run (no network). Previous report: 2 high `xlsx` advisories (no fix; XLSX parsing restricted), 1 moderate dev-only `esbuild`. Secret scan: custom regex scan over the tree, matches classified as fake fixtures (the new tests use `test-key-not-real-0000`); not gitleaks/trufflehog; cannot prove absence of unusual secrets.

## Remaining for Phase 4.2 closure
1. Reproduce `npm ci`, full suite (expect 788/788) and `vite build` where the network allows.
2. Full-stack browser QA on the real production build at 3 viewports covering the full list in the brief (re-point `qa/real/qa-fullstack.py` or `qa/storage-smoke` at the Vite build).
3. Live Turso / object-store tests remain BLOCKED pending owner approval.
## Owner decisions still needed (do not block mock-only closure)
Object-storage provider and dependency (Vercel Blob / R2 / Supabase) — none selected; `ARTIFACT_BACKEND=object` still fails closed. Guardian handles any account/payment verification.
