# Integration Status (2026-12-04)

## CURRENT (2026-12-16, Phase 4.2o)
| Integration | State |
|---|---|
| Turso (primary metadata DB) | adapter, classification, paginated export, crash-safe import IMPLEMENTED; EMULATED (SQLite/Hrana emulator) tests and 242/242 real-Chromium storage QA (production bundle, 3 viewports); **LIVE: BLOCKED / NOT TESTED** (`npm run live:turso` = NOT RUN, no owner env; 14 checks incl. ArtifactStore; owner procedure: `docs/OWNER-RUNBOOK-LIVE-TURSO-4.2.md`) |
| Upstash REST adapter | IMPLEMENTED, MOCKED only |
| Object storage | NOT SELECTED; `ARTIFACT_BACKEND=object` fails closed; the mock provider is a contract test double, not an integration |
| Local artifact bytes | IMPLEMENTED, same-host only, not globally durable |
| FreeLLMAPI direct (primary gateway) | adapter IMPLEMENTED, MOCKED; live inference NOT TESTED |
| Google Sheets | IMPLEMENTED, MOCKED; live NOT TESTED |
| Android / messaging / research retrieval | BLOCKED / NOT IMPLEMENTED |

(Older dated entries below are history; where they conflict with the CURRENT section above, the CURRENT section wins.)

- Providers (FreeLLMAPI/OmniRoute/custom): adapters exist; live inference NOT TESTED. Vercel AI Gateway stays opt-in (ENABLE_VERCEL_AI_GATEWAY=false).
- Model capability registry: IMPLEMENTED (api/_lib/model-registry.js, MOCKED tests PASS) — NOT wired into routing/UI yet.
- Google Sheets: write path + range locks + reconcile route (POST /api/sheets-reconcile) IMPLEMENTED, MOCKED tests PASS; live connection NOT TESTED. Range locks use claim-then-recheck over separate adapter calls: correct for a linearizable store (argument in DECISIONS.md), UNPROVEN on any real shared store. GOOGLE_SHEETS_REQUIRE_SHARED_STORE exists for fail-closed. The D1 adapter lives in the gateway project only; the Vercel app has NO shared store wired.
- App storage: MemoryAdapter (process), FileAdapter (same host). Shared store NOT IMPLEMENTED in the app.
- Research retrieval NOT IMPLEMENTED. Android BLOCKED. Messaging BLOCKED. Mission "Run with CORE" handoff NOT IMPLEMENTED. Mission JSON export UI NOT IMPLEMENTED (helper exists).

## 2026-12-05 (3.9F)
- Model registry → routing: IMPLEMENTED (mocked tests PASS), wired into CORE execution via makeInvoke/runInference. Live evidence: NOT TESTED (needs a reachable FreeLLMAPI; run /api/models?probe=json). On Vercel the registry lives in the process-local adapter, so evidence resets on cold start until a shared store exists (NOT IMPLEMENTED).
- FileAdapter: same-host only; hardened reaper guard (see ledger).
- FreeLLMAPI live authentication/inference: BLOCKED — live gateway verification unavailable.


## 3.9K
Mission workspace → /api/missions (PASS, mocked + SSR smoke). Mission workspace → /api/core-task ("Ask CORE for a plan"): NOT TESTED live. External storage/sandbox: NOT CONFIGURED.


## 3.9K.1–3
Mission workspace UI ↔ /api/missions: PASS in real Chromium against the real bundle (mock provider). "Ask CORE" ↔ /api/core-task: PASS against the MOCK provider only; live provider NOT TESTED.

## Status as of 3.9L (2026-12-06)
| Integration | Status |
|---|---|
| FreeLLMAPI (auth, /models, inference) | BLOCKED — no live access in this session |
| CORE against a real provider | NOT TESTED |
| CORE content → workspace edits (provenance) | PASS (mocked, adversarial) |
| PDF/DOCX/image/source handlers | PASS (mocked fixtures) / pdfjs on Vercel NOT TESTED |
| Browser companion (desktop Chromium) | PARTIAL — protocol PASS (mocked); live sites NOT TESTED |
| Android tablet automation | NOT TESTED (stock Chrome has no official extension support) |
| Sandbox test execution | BLOCKED — awaiting your approval; nothing provisioned |
| Shared KV / object storage | NOT PROVISIONED |
| Google Sheets live | NOT TESTED |
| Notifications / PWA push | NOT STARTED |
| Amazon/Pinterest, Grok/Instagram, Project Development agents | NOT STARTED |

## Delta at 3.9L.1
Workspace UI (4b + pipeline) real-browser PASS 171/171 (mock provider) · Project analyzer/pipeline PASS (mocked, real temp workspace) · Companion: Claude MANUAL-HANDOFF ONLY, others assisted+acknowledgement, all NOT TESTED live · PDF Vercel runtime NOT TESTED · everything else unchanged from 3.9L.


## Phase 4.0 additions
| Integration | Status |
|---|---|
| Orchestration engine with real providers | NOT TESTED (mock only) |
| Live gateway diagnosis (`config_diagnose live`) | NOT TESTED |
| Grok / Instagram sending | NOT BUILT (grant decision logic only) |
| Push notifications / PWA install | NOT BUILT |
| Amazon / Pinterest tooling | NOT BUILT (skill text only) |


## 2026-12-09 update (4.2c)
Turso: adapter + classification + paginated export + crash-safe import IMPLEMENTED, MOCKED tests PASS (SQLite-backed HTTP mock); **LIVE: BLOCKED** (owner must provision). Upstash: MOCKED only. Object storage: NOT STARTED. Artifact bytes: local filesystem only.


## Update 2026-12-10
| Integration | Status |
|---|---|
| Turso (primary metadata DB) | MOCKED (SQLite-backed emulator); LIVE NOT TESTED; quota detection PROVISIONAL |
| Object storage for artifacts | Interface + MOCKED contract suite; NO real adapter; LIVE NOT TESTED; BLOCKED on owner decision/approval |
| FreeLLMAPI direct | LIVE NOT TESTED in this session (no owner endpoint available) |
| Isolated sandbox (Phase 4.3) | NOT STARTED; project test/build execution BLOCKED |

## Update 2026-12-10 (4.2f)
| Integration | Status |
|---|---|
| Engine review / change-application quota failure paths | MOCKED (real route + guard, mocked storage and gateway); PASS 17 tests |
| Interrupted-import recovery API | MOCKED; PASS 13 tests |
| Interrupted-import recovery UI | Supplementary smoke PASS (esbuild + React 19, real handlers, mocked storage); production-build QA NOT TESTED |
| ArtifactStore object contract | MOCKED provider; PASS 7 new + 23 earlier; no real adapter; LIVE NOT TESTED |
| Production build (`vite build`) | **BLOCKED** in 4.2g (no network; `vite` not installable) |
| Full-stack storage browser QA (`qa/real/qa-storage.py`, 3 viewports) | **BLOCKED** (needs Vite build); harness fixed for lost-response (4.2g), never re-run end to end |
| Reconcile pagination (object + metadata) | IMPLEMENTED, MOCKED tests PASS (18); LIVE NOT TESTED |
| Lost-response replay (route level) | MOCKED tests PASS (5); browser-level run BLOCKED |
| Owner-run live Turso check (`qa/live/turso-live-check.mjs`) | IMPLEMENTED; verified only against the emulator; **LIVE: NOT TESTED (no credentials)** |
| Turso, object store, FreeLLMAPI live | NOT TESTED / BLOCKED (unchanged) |

## Phase 4.2h evidence update (2026-12-11)
- npm ci / npm test 825/825 / vite build: PASS (local; tests mocked/emulated).
- Production-bundle storage QA, 3 viewports, emulated Turso: FAIL 142/159 (not live Turso).
- Live Turso: NOT TESTED. Object storage: NOT TESTED (no provider selected). npm audit: FAIL (3 advisories).

## Phase 4.2i (2026-12-11)
- npm test 826/826 (local, mocked/emulated); build PASS; production-bundle storage QA 200/200 at 1280x900, 800x1280, 390x844 (emulated Turso, NOT live).
- Live Turso: NOT TESTED (no env). Object storage: NOT TESTED, no provider selected, `ARTIFACT_BACKEND=object` fails closed. npm audit: FAIL (3).
