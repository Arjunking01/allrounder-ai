# Known limitations (2026-12-05)

## CURRENT additions (2026-12-12, Phase 4.2l)
- Stable owner identity is NOT implemented: owner = per-login session id, so data and backups are reachable only within one login. Cross-login restore NOT READY (plan in `docs/PHASE-4.2L-REPORT.md` section 4).
- Backup files are integrity-checked, not authenticated; export is verbatim (contains your content and approval nonces). Active grants are never restored; skills/grants/task approvals are domain-validated. As of 4.2m every exported prefix is domain-validated (`docs/PHASE-4.2M-PREFIX-CLASSIFICATION.md`): a task with a pending approval, an unexpired mission lease, any unfinished orchestrator run, a live idempotency claim and an active grant are NOT restored (listed in the preview). Restored `completed`/`validated` claims on missions, runs and skills remain unauthenticated history. Note: task records DO embed approval nonces; only the separate `nonce:` markers are not exported.
- Export scans `mission:`/`task:` globally before owner filtering: a very large store fails loudly at the scan cap (availability limitation, never truncates).
- (4.2m) ArtifactStore quota/duplicate/fencing now rest on adapter-atomic claim + reservation-ledger records, so two instances sharing one adapter cannot overshoot or duplicate — **proven only against a linearizable test adapter (MemoryAdapter/emulated), NOT live Turso/Upstash**. Transient phantom reservations (overcount) can persist until `reconcile()`; a pre-4.2m `uploading` row without a claim is not treated as a duplicate.
- Live Turso, object storage, FreeLLMAPI inference, Android/device: NOT TESTED / BLOCKED. Excel compatibility of exported workbooks: NOT TESTED.

(Older dated entries below are history; where they conflict with the CURRENT section above, the CURRENT section wins.)

- Live FreeLLMAPI/provider inference, live Google Sheets: never tested. npm ci / Vite build / npm audit / browser QA: not run (no network in the build sandbox).
- No shared store in the Vercel app: sessions/approvals/registry evidence/FileAdapter locks are process-local or same-host only.
- XLSX parsing stays disabled; no parser is installed (xlsx removed in 4.2j). XLSX export works via the in-repo write-only writer (verified with SheetJS, openpyxl, LibreOffice; NOT with Microsoft Excel). File/ZIP pipeline, browser companion, mission pause/resume machine, specialist workflows (project dev, Amazon/Pinterest, Grok outreach), notifications: NOT IMPLEMENTED.
- Routing: no capability scores for coding/reasoning (no verified evidence source); no per-model token accounting.
- Sheets range locks are correct only on a linearizable shared store (see DECISIONS #6).
- (2026-12-06) Mission UI (BackendMissions.jsx) uses window.prompt/confirm and has no React render tests. ZIP archives are inspected statically only; the archive itself is not stored; ≈3 MB via API.


## Phase 3.9K additions
- Artifact bytes are host-local; not globally durable (docs/STORAGE-AND-SANDBOX-OPTIONS.md).
- Uploaded project tests/builds are never run (no sandbox): BLOCKED.
- Workspace UI has had only a server-render smoke test, no real browser/tablet QA.
- CORE does not yet apply edits automatically; edits require an approved plan and go through apply_edits.
- PDF/Word/image handlers not implemented; XLSX reading disabled. npm audit reports xlsx (high, no fix) and esbuild (moderate, dev server).
- Uploads limited to ≈3 MB on this route.


## 3.9K.1–3 additions / corrections
- CORE does not apply edits itself; edits are made by the signed-in user and may cite a CORE task as unverified provenance.
- Browser QA is emulated-viewport Chromium only; no physical Android tablet, no screen-reader or contrast audit.
- Reviewer model identity is recorded only when the task record contains it.
- Review PASS is never test evidence; project tests/builds remain BLOCKED (no sandbox).
- Storage/sandbox provider comparison not re-verified against live documentation.

## Added in 3.9L
- CORE-generated file content is bounded by the 12,000-character per-agent output cap; large files need several tasks or manual entry. Provenance proves "equals the stored task record" only — not correctness.
- PDF: text layer only (no OCR; scanned PDFs report `hasTextLayer:false`). DOCX: plain text; images: identify + dimensions only; SVG refused. XLSX remains disabled. pdfjs on the Vercel runtime is NOT TESTED.
- Browser companion is a human-in-the-loop prototype; site selectors are unverified, Android support is unknown, provider terms were not verified, companion→app auth is undecided. See docs/BROWSER-COMPANION.md.
- Phase F workflows, notifications, sandboxed test execution, shared storage: not built / not provisioned.

## Added in 3.9L.1
- Claude web is manual-handoff only (terms restrict scripted access); other providers' terms unverified; no live site test; Android unknown.
- PDF: Node 22 only verified; Vercel runtime NOT TESTED; `engines` field not tightened. Active-content PDFs are reported, never executed.
- Project pipeline derives status from recorded evidence but has no worker delegation loop yet; tests/build remain BLOCKED (no sandbox).
- Real-browser QA used a mock provider and fake credentials; physical tablet not tested.

## Added in 4.2c (2026-12-09)
- Quota detection for Turso is a wording heuristic ("blocked"/"quota"); the real data-plane BLOCKED response is undocumented and NOT live verified.
- When the primary DB itself is blocked, a mission pause often cannot be persisted; the app says so and claims nothing. Pause hooks exist on the `/api/missions` path only; the run engine is not wired.
- Import/rollback atomicity is per record (no multi-key transaction). Byte-identical concurrent writes inside the mutate→confirm window are indistinguishable from ours.
- Object storage for artifacts is still local-filesystem only (NOT globally durable on Vercel). Storage panel browser QA, a11y and tablet checks NOT done. Dependency audit NOT run. `npm ci`/build BLOCKED in the authoring environment.
- Phases 4.3, 4.4, background queue, browser companion, F3/F4, G remain NOT STARTED.


## Phase 4.2d additions
- Storage halt is process-local and non-durable; see docs/PHASE-4.2D-REPORT.md.
- Export is not a point-in-time snapshot; count cross-check only on Memory and Turso adapters.
- Artifact bytes remain local-only (not globally durable) until object storage ships.


## Phase 4.2e additions (2026-12-10)
- Object-storage backend exists only as an interface + mocked suite. No real provider adapter; artifact bytes in a deployed app remain local/ephemeral and NOT globally durable. Signed URLs not implemented.
- Turso quota detection: official docs say BLOCKED error code; exact data-plane HTTP response undocumented => PROVISIONAL until a live owner-run test.
- Dedicated tests for review-stage and change-application-stage storage failures are still missing (generic guard coverage only).
- Storage panel has no recovery control for interrupted imports; Storage panel browser QA not performed.
- Multi-instance quota halt is not coordinated: each serverless instance detects independently.

## Phase 4.2f additions (2026-12-10)
- Halt after quota is process-local; a durable pause exists only when the response says `pause.persisted: true`. No cross-instance halt without shared durable infrastructure.
- After a lost reviewer verdict, resume re-requests the review once (one extra read-only provider call; no project side effect).
- Import recovery is journal + read-based reconciliation, not atomic. The recovery preview is a snapshot; records are re-read when you act. After a lost final journal save the journal can look "rollback running" until its lease expires (~60 s); the UI says so.
- The new recovery UI has been exercised only in a supplementary esbuild/React 19 Chromium smoke, not on the Vite production bundle with React 18. Full-stack browser QA: NOT TESTED/BLOCKED.
- ~~`reconcile()` assumes a provider `list(prefix)` returns the whole prefix~~ **RESOLVED in 4.2g (MOCKED)**: provider `list` may return a plain array (= complete, legacy) or `{items, cursor}`; `ObjectBackend.listAll()` follows cursors and refuses (`object_list_incomplete`) stalled/cyclic cursors, out-of-prefix keys and page/object caps; metadata scans page with the `after` cursor (`artifact_list_incomplete`). A real adapter must still pass this contract in a live test (NOT TESTED).
- **Phase 4.2g open blockers:** production `vite build`, `npm ci`, `npm audit` and the full-stack storage browser QA (`qa/real/qa-storage.py`) could NOT be run (no network, no `vite`/React 18/`xlsx`/`pdfjs-dist@4.10.38`). The historical "197/200" result has no preserved evidence in the archive and is UNVERIFIED.
- A replayed recover request re-saves the journal with unchanged content (its version counter bumps); user records are untouched.
- Object backend: still a provider-independent contract with a MOCK provider; no real adapter, not live-verified, not globally durable.

## Phase 4.2h additions
- Quota pause writes at most 20 linked missions per failure; the response now reports `totalLinked/processed/omitted/truncated` and `persisted` is true only if all were saved. A repeat attempt handles the remainder.
- Task-to-mission lookup reads at most 200 of an owner's missions (`lookupMayBeIncomplete` flags it); `MissionStore.list` reads at most 500 adapter rows before owner filtering.
- `npm audit`: `xlsx` high-severity advisories with no upstream fix; `vite/esbuild` dev-server advisory (fix needs a breaking upgrade).
- Storage QA (emulated Turso, production bundle): 17 of 159 checks FAIL, including a missing visible focus ring on the agent goal input. See PHASE-4.2H-REPORT.md.

## Phase 4.2i additions
- Chromium re-sends a POST whose connection dropped before any response byte up to twice (3 server attempts observed). The app issues one request; safety relies on server idempotency (journal/rollback verified idempotent).
- Rollback treats `conflict`-state ops (record changed by another writer, outcome unprovable) as not ours; the result can read "rolled back" while that record remains (it holds the other writer's data).
- Storage QA evidence is emulated Turso only. `npm audit` still FAILS (xlsx x2 production, esbuild/vite dev-only).

- (4.2j) Rollback status asymmetry: an op left in `conflict` (outcome unprovable, record differs) is skipped, so the journal can end `rolled_back` with `needsAttention=true`; an op the import provably wrote and that changed later ends `rollback_incomplete`. Pinned by test/phase-42j-conflict-rollback-status.test.js; owner may want a stricter rule.
- (4.2j) QA run recorded an external request to fonts.googleapis.com that was not traced; production CSP (`vercel.json`) may block it.
- (4.2k) Storage owner = per-login random session id (`auth.js token()`); backup/restore and shared records are effectively session-scoped (7-day cookie). Needs a stable-owner-id decision + migration.
- (4.2k) Export is verbatim (no field-level redaction); bundles are sensitive. Import re-validates ownership/shape by key only; `grant:`/`skill:` records are not domain-validated on import (owner-only; checksum is unkeyed).
- (4.2k) `mission:`/`task:` export scans are global (maxScanned can refuse exports as total data grows). ArtifactStore quota check is read-then-write (slight overshoot under concurrency); local duplicate detection is not atomic across concurrent identical uploads.
- (4.2k) Google Fonts `@import` removed (blocked by production CSP anyway); UI uses system fonts.
- (4.2n) Browser QA ran on the production bundle with REAL Chromium but against EMULATED Turso and a MOCK provider, at emulated viewports; no physical Android tablet, no live Turso, no real object storage.
- (4.2n) ArtifactStore correctness is proven against a linearizable TEST adapter and fault injection; the real-adapter proof is the extended `npm run live:turso` (NOT RUN). After a tombstone whose response was lost, the row's bytes remain until reconcile/cleanup (never a live row).
- (4.2o) Object storage: undecided; see `docs/OBJECT-STORAGE-DECISION-BRIEF-4.2.md` (free tiers change and overage is billed automatically; whether a payment method is required was NOT verified). Live Turso: owner runbook `docs/OWNER-RUNBOOK-LIVE-TURSO-4.2.md`, NOT RUN.
- (4.2o) QA scripts that read the DOM immediately after an async fetch can be racy (one such check in `qa-workspace.py` was fixed); prefer waiting for the asserted text.
