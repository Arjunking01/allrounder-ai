# ALLROUNDER AI — Phase 4.1 release report (continuation of 4.0; honest checkpoint, NOT final-complete)
Baseline: Phase 4.0 ZIP (SHA-256 c8b24be4…e2da7, verified). Environment: Node 22.23.5.

## Added in 4.1
| Item | Status |
|---|---|
| Run UI (`src/RunPanel.jsx`, `src/lib/run-client.js`) inside Mission Workspace: create run, plan table with dependencies/tiers/models/attempts, step / run-all / pause / resume / cancel, usage + call ledger, deterministic-check and independent-review results, completion criteria, change preview, explicit approval checkbox, apply via change control | IMPLEMENTED. Compiles (esbuild). **NOT browser-tested, NOT Vite-built.** View-model logic unit-tested (7 tests). |
| Notification UI (`src/NotificationsPanel.jsx`): history, unread, mark read, optional browser alerts only while the app is open | IMPLEMENTED, NOT browser-tested. No push, no service-worker notifications, no PWA update handling. |
| Mission linkage: `mission.linkedRuns` (state, verification, applied batch) updated on every run action | IMPLEMENTED, tested. Mission completion rules unchanged (still CORE-task evidence/attestation). |
| Lifecycle notifications: started, paused, resumed, waiting, ready for approval, blocked, failed, completed (only after apply), release ready | IMPLEMENTED, tested (mock). |
| Durable storage adapter (Upstash Redis REST), opt-in | IMPLEMENTED, mock-tested. **Live NOT TESTED**; needs your approval to create a free database. |
| Storage/sandbox research from current docs | DONE: `docs/STORAGE-AND-SANDBOX-OPTIONS-4.1.md` |
| Legacy agent analysis | DONE (no migration): `docs/LEGACY-AGENTS-DISPOSITION.md` |

## Verification
- Full suite: 626 tests expected; all new tests PASS; the **2 PDF tests remain FAIL/BLOCKED**: pinned `pdfjs-dist@4.10.38` cannot be installed (network refused). A locally available pdfjs-dist 6.2.108 returns `unreadable_pdf` for the fixtures under Node 22.23.5, i.e. it is not a compatible substitute (finding relevant to the "verify pdfjs compatibility" item).
- `npm ci`: BLOCKED. Vite production build: BLOCKED. `npm audit`: NOT TESTED. Real-browser, tablet, PWA QA: NOT TESTED. Live gateway / real inference / real end-to-end mission: NOT TESTED.

## Not done (unchanged or still open)
F2 sandbox runner (researched; BLOCKED) · F3 product-research/Pinterest tooling · F4 Grok/Instagram sending and monitoring · Phase E browser-companion extensions (response collection, usage-limit detection) · PWA install/update · legacy-agent migration · Phase H certification · tablet QA.

## Owner decisions
1. Approve creating a free Upstash Redis database and set `TASK_STORE=upstash` + URL/token in Vercel (Preview first).
2. Approve Vercel Sandbox use (Hobby quota, no billing) so a runner can be built.
3. Optional: `ALLROUNDER_STRONG_MODELS`, `ALLROUNDER_USER_ADDRESS`.
