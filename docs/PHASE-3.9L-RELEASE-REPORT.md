# ALLROUNDER AI — Phase 3.9L checkpoint report

**This is a CHECKPOINT, not the final release.** Remaining scope is listed honestly below. Nothing was deployed or published.

## Implementation matrix (from actual source)
| Component | Actual implementation | Tests | Remaining |
|---|---|---|---|
| FreeLLMAPI | Sanitised key, diagnosis, `/api/models?probe`, routing evidence | MOCKED | **Live: BLOCKED** (no credentials/tunnel here) |
| CORE routing | Capability-aware, independence-aware (3.9F) | MOCKED | Token budgets per model, hard capability needs |
| Mission Control | Durable state machine, recovery, UI, checkpoints | MOCKED + real-browser (workspace) | Notifications, shared store |
| File pipeline | ZIP inspector, artifact store, workspace, release+manifest; **new**: PDF/DOCX/image/source handlers | MOCKED fixtures, real parsers | OCR, XLSX, direct upload >3 MB |
| Change control | Plan→approve→journaled edits→bound review; **new**: CORE content with server-task-record provenance | MOCKED (adversarial) | Browser QA of panel 4b; live CORE run |
| Browser companion | **New** protocol, store, routes, MV3 prototype | MOCKED + static | Live sites, Android, auth — NOT TESTED |
| Specialist agents (F.1–F.3) | Not started | — | All |
| Notifications | Not started | — | All |
| Sandbox execution | Options re-checked; nothing provisioned | — | **BLOCKED** pending approval |

## Result labels
- Mocked PASS: 569/569 `node --test` (Node 22.23.5); production build (Vite) PASS.
- Real-browser (Chromium/Playwright, mock provider, fake credentials) PASS: existing workspace QA 120/120 (desktop, tablet-touch, 390 px). New panel 4b and companion: **NOT TESTED** in a browser.
- Live PASS: **none**. FreeLLMAPI, real inference, CORE against a real provider, Google Sheets, live AI sites, Android tablet, push notifications: **NOT TESTED / BLOCKED**.
- Lint: **NOT RUN** (no linter configured). `npm audit`: **FAIL as before** — xlsx high ×2 (no fix; reading disabled and unused), esbuild moderate (dev server only). `pdfjs-dist@4.10.38` added with no new advisories; it is newer than the version fixed for the known 2024 PDF.js script-execution issue and runs with eval disabled. PDF parsing on the Vercel runtime: NOT TESTED.

## Security notes (new this checkpoint)
- Provenance is limited to what the server can prove: bytes equal the stored CORE task record. It never claims correctness, and the review-independence rules are unchanged.
- Client-supplied content/identity are never trusted on the CORE-content path. Writes remain gated by an **approved** plan, exact scope, secret scan, per-file base-version check and the journaled batch.
- Document handlers never execute content; DOCX rejects macros/DOCTYPE/traversal/bombs; SVG refused; previews redact secrets.
- Companion: narrow host permissions, no cookie/credential/storage-of-secrets access, never clicks Send; approved-prompt hash enforced server-side; results stored as unverified.
- Known gap: the Level-1/2/3 permission policy exists in the gateway/approvals for CORE tools, but **no code yet enforces Level-2 outreach templates or Level-3 publishing for Phase F** (not built).

## Environment variables
Unchanged; see `.env.example` (placeholders only) and `docs/FREELLMAPI-OPERATIONS.md`. No new variables.

## Deployment (unchanged; do not deploy without your authorization)
`npm ci` → `node --test` → `npx vite build` → deploy through your existing Vercel project. After deploy check `/api/models?probe=1` with your own configured key. The companion is **not** part of the web deployment; load it manually (see docs/BROWSER-COMPANION.md).

## Migration / rollback
No data migration. New keys `bjobs:<missionId>` are additive. Rollback = redeploy the previous checkpoint ZIP (SHA-256 c8ebe4ac…cba9e) and `npm ci`.

## Known limitations (new or confirmed)
CORE content is limited by the 12,000-char agent output cap (few small files per task); docs-level OCR absent; image handler identifies only; DOCX is plain text only; PDF text layer only; project tests/builds never run (BLOCKED); storage is host-local unless you approve shared storage; companion selectors unverified.
