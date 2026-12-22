> HISTORICAL DOCUMENT. This is the root README as shipped through Phase 3.4. Many capability statements below (for example .xlsx import) describe EARLIER phases and are NOT current. See the root README.md for the current Phase 3.5 state.

# ALLROUNDER AI — private personal workspace

A mobile-first, ChatGPT-style personal AI workspace. The current release candidate is **Phase 2.0.7 (built on the supplied Phase 2.0.5 archive; see docs/PHASE-2.0.7-RELEASE-REPORT.md)**. Earlier lineage: Phase 2.0.1 routing-reliability recovery build: rebuilt from the available Phase 1.9 archive with bounded chat attachments, attachment-aware workbook backups, import deduplication and additional API hardening. It is not the unavailable historical local checkpoint `9a1ed80`; see `docs/PHASE-2.0-VERIFICATION.md` for provenance and gates. It remains an evolving foundation, not a claim that provider access, unlimited free usage, live OneDrive sync or production deployment is already working.

## What is included

- Separate workspaces: General AI, ALLROUNDER HELPER, artistic.Aura, Personal Coding, Research & Learning.
- Chat history and bounded extracted attachment context saved in this browser's local storage; storage quota still applies.
- Automatic ranked model attempts across configured gateways (up to four inference attempts); manual provider/model selection.
- Bounded chat input validation, per-model timeouts, sanitized provider failure diagnostics and no-store API responses.
- Node built-in automated tests for gateway configuration, request validation and signed sessions.
- OpenAI-compatible gateway adapters for FreeLLMAPI, OmniRoute and one optional custom gateway.
- Server-side environment variables for provider URLs and keys. Keys are never embedded in frontend code.
- Private password gate with signed HttpOnly session cookie.
- Excel `.xlsx` export/import with `Workspaces`, `Chats`, `Messages`, `Missions`, `ToolRuns`, `AgentRuns`, and `AppInfo` sheets.
- Bounded, browser-local `.xlsx` worksheet text extraction for the approved local orchestrator and chat attachments; no source file bytes are uploaded except extracted text when the user explicitly sends a message to the configured model.
- Responsive tablet/mobile interface and installable PWA manifest.

## Important limits and honest status

1. **No unlimited free tokens:** this app does not create or unlock provider quota. It uses only the accounts and quotas you are authorized to use. Fallback can try another configured model, but cannot guarantee uninterrupted service.
2. **Gateway compatibility:** FreeLLMAPI and OmniRoute must expose an OpenAI-compatible `/chat/completions` endpoint. Configure the actual reachable HTTPS base URL and valid model IDs. A local `localhost` URL on your tablet will not be reachable from Vercel's cloud functions.
3. **Excel/OneDrive:** workbook export/import is implemented. Live sync to a personal OneDrive workbook is not included. Microsoft's Graph workbook APIs do not support personal OneDrive accounts in the same way as OneDrive for Business; do not assume a workbook link alone grants cell-level API access. A separately designed and tested file-sync/OAuth workflow is required before enabling live sync.
4. **Paid gateway safety:** Vercel AI Gateway is disabled by default. It is included only when `ENABLE_VERCEL_AI_GATEWAY=true` is explicitly set. Review billing before enabling it. FreeLLMAPI and OmniRoute are tried first by the example priority settings.
5. **Chat storage:** chat history currently lives in this browser's local storage. It is not yet a cloud-synced database and may be lost if browser site data is cleared. Export the workbook regularly.
6. **Attachments:** chat supports up to five UTF-8 text/code or modern `.xlsx` files per send. Extracted context is capped at 45,000 combined characters and labelled as untrusted reference data. PDF, DOCX, images, legacy Excel and archives are unsupported. The extracted text is sent to the configured provider only when the user sends the message; it is also stored locally and included in workbook backups. Local browser storage quotas apply.
7. **No terminal execution:** a remote shell is intentionally not exposed in this first release. It requires isolated sandboxing, authorization and strict resource limits.
8. **Private deployment:** do not deploy publicly until `APP_PASSWORD` and `SESSION_SECRET` are configured. Use Vercel deployment protection as an additional layer. Do not publish a public repo containing `.env` files or secrets.

## Setup and deployment

1. Upload this project to a **private** GitHub repository from your tablet.
2. Import that repository into Vercel.
3. Vercel AI Gateway is optional and disabled by default. To explicitly opt in, set `ENABLE_VERCEL_AI_GATEWAY=true`; on Vercel deployments the function can use `VERCEL_OIDC_TOKEN`. Review any applicable billing before enabling it. For local development, use `AI_GATEWAY_API_KEY` only in an ignored `.env.local` file.
4. In Vercel Environment Variables, keep these required app secrets configured for Production (and Preview if you use previews):
   - `APP_PASSWORD`: a unique, long password used only for this app.
   - `SESSION_SECRET`: a randomly generated secret of at least 32 characters.
5. Optional additional gateways can also be configured through Vercel Environment Variables:
   - `FREELLMAPI_BASE_URL`, `FREELLMAPI_API_KEY`, `FREELLMAPI_MODELS`, `FREELLMAPI_PRIORITY` as applicable.
   - `OMNIROUTE_BASE_URL`, `OMNIROUTE_API_KEY`, `OMNIROUTE_MODELS`, `OMNIROUTE_PRIORITY` as applicable.
   - Optional `CUSTOM_GATEWAY_BASE_URL`, `CUSTOM_GATEWAY_API_KEY`, `CUSTOM_GATEWAY_MODELS`, `CUSTOM_GATEWAY_PRIORITY`.
6. A base URL should be the gateway's OpenAI-compatible API root, commonly ending in `/v1`. The app appends `/models` and `/chat/completions`.
7. Set model IDs as comma-separated values in priority order. In automatic mode, the app attempts up to four models in provider priority order. Each inference attempt has a bounded timeout (default 12 seconds, clamped to 3–15 seconds) so a failed provider cannot consume the entire serverless function window.
8. Redeploy after adding or changing environment variables.
9. Open the deployed site, sign in, and check **Settings & data → AI gateway status**.

## Local development

Requires Node.js 20+ and npm. Run `npm install`, then `npm test` for the dependency-free API unit tests. Copy `.env.example` to `.env`, fill required variables, then use Vercel CLI (`vercel dev`) so `/api/*` serverless routes run. Plain `vite` starts the frontend only and does not provide the API routes.

## Excel workbook schema

- `Workspaces`: WorkspaceID, Name
- `Chats`: ChatID, Workspace, Title, CreatedAt, UpdatedAt
- `Messages`: MessageID, ChatID, Workspace, Role, Content, Provider, Model, CreatedAt, Attachments
- `Missions`: mission metadata, `StepsJSON`, and `EventsJSON`
- `ToolRuns`: bounded local tool execution records, `OutputJSON`, and error/status fields
- `AgentRuns`: bounded orchestrator plans, step checkpoints, results and event history in `RunJSON`
- `AppInfo`: schemaVersion and export timestamp

The import path merges chats and nested records by stable IDs, preserves existing records, and does not delete existing browser data. Imported attachment context is sanitized and capped at 60,000 characters per message.

## Current verification notes

See `docs/PHASE-2.0-VERIFICATION.md` for the measured test count and incomplete release gates. The automated tests cover provider URL/configuration rules, paid-gateway opt-in, configured/live model allowlists, provider-round-robin fallback, bounded attachments, backup deduplication, request validation, upstream response limits, timeout bounds and session-cookie integrity. They do not prove that a live provider can generate a response. The `/api/models` response deliberately labels catalogue reachability separately from inference testing.

## Phase 2.0.9 — Request-contract fix, build-config audit

Built from the verified Phase 2.0.8 archive (sha256 0db5632f…97fc59, 141,994 B). New: `src/lib/chat-payload.js` keeps every `/api/chat` request inside the server limits (≤60 messages, ≤20,000 chars per message, ≤60,000 total, ≤120,000 bytes) by dropping the oldest history and shortening over-long stored replies, and it refuses — before sending, with prompt/files kept — a prompt+attachment that cannot fit; `vite.config.js` registers the declared React plugin; dependency/import consistency tests. **Still not build-certified:** the npm registry and SheetJS CDN are unreachable here, so there is no lockfile, no Vite build and `xlsx@0.18.5` is unpatched. See `docs/PHASE-2.0.9-RELEASE-REPORT.md`.

## Phase 2.0.8 — Certification and hardening

Built from the Phase 2.0.7 archive (sha256 9eb91812…da2d85, verified). The 4-attempt maximum bounds **upstream inference calls per user request**; discovery is separate and skipped (provider-wide-failed) candidates do not consume attempts. Session-expiry 401s carry `code:"session_required"`; provider 401s are never returned as app 401s. Login now compares HMAC digests and adds a failure delay (friction only, **not** a global rate limit). Still **not build-certified** (registry unreachable): see `docs/PHASE-2.0.8-RELEASE-REPORT.md`.

## Phase 2.0.7 — Discovery/inference separation and routing certification

- Catalogue discovery uses an explicit failure matrix (`catalogueFallbackPolicy` in `api/_lib/gateway.js`; table in the release report). Invalid JSON, invalid schema, empty catalogue, empty allowlist intersection and HTTP 401/402/403 yield **no models**. Unreachable catalogue, timeout, 404/405/501, 408/429/5xx may offer the owner-configured allowlist, always labelled `configured_allowlist_offline` / unverified, never "live".
- A catalogue is never proof of inference. `/api/models` reports `inferenceTested:false`; `/api/chat` reports `inferenceVerified:true` only after a real answer.
- Automatic routing: live-verified candidates first, then labelled unverified ones; provider-interleaved, de-duplicated, max 4 attempts, 55 s deadline. Manual mode uses exactly the chosen provider/model and never switches.
- **Build status: NOT certified.** No lockfile and no Vite production build were produced in the authoring sandbox (npm registry unreachable). Run `npm install` then `npm run build` and commit `package-lock.json` (see docs/PHASE-2.0.7-CONTINUATION-HANDOFF.md).

## Phase 2.0 — Attachment-aware recovery and hardening

Chat attachments are extracted in the browser for supported UTF-8 text/code and `.xlsx` formats. Up to five files are accepted; extracted content is bounded to 45,000 combined characters, stored in the local conversation and backed up in the `Messages` worksheet. Failed sends restore the prompt and selected files without leaving duplicate pending messages. Workbook import performs ZIP/XLSX preflight, sheet/cell bounds, per-message attachment-context sanitization and stable-ID deduplication. API POST routes validate same-origin requests and body sizes; upstream JSON is streamed through size limits. Vercel AI Gateway remains opt-in. See the verification ledger for deployment blockers.

## Phase 1.8 — Safe local spreadsheet intake

Agent Lab can now read bounded `.xlsx` workbook data directly in the browser using the existing `xlsx` dependency. Before handing the archive to the spreadsheet parser, the reader validates ZIP central-directory structure, rejects encrypted, ZIP64 and multi-disk archives, caps entry count, expanded bytes and compression ratio, and requires core XLSX workbook parts. Worksheet extraction is limited to 8 sheets, 100 rows per sheet, 30 columns per sheet, 1,000 cells total and 40,000 output characters. Legacy `.xls`, macro-enabled `.xlsm`, PDF, DOCX and images remain unsupported. Formula parsing is disabled; no formulas are evaluated and no file bytes are uploaded. This is bounded client-side parsing, not a security certification of the third-party parser; keep the dependency updated and only open files you trust.

## Phase 1.7 — Safe local text-file ingestion

Agent Lab can read `.txt`, `.md`, `.json` and `.csv` files directly in the browser (maximum 50 KB), plus modern `.xlsx` workbooks (maximum 1 MB). XLSX intake checks the ZIP central directory before parsing, rejects encrypted/ZIP64/multi-disk archives and unsafe compression ratios, caps expanded content at 4 MB, allows at most 8 worksheets, 100 rows per sheet, 30 columns per sheet, 1,000 total cells and 40,000 extracted characters. The reader rejects `.xls`, `.xlsm`, malformed workbook containers and oversized worksheet ranges. It uses the existing SheetJS `xlsx` dependency, with formula parsing disabled; formulas are not evaluated. File bytes are read in the browser and are not uploaded by this feature. PDF, DOCX, images and general archives remain unsupported.

## Phase 1.6 — Bounded local orchestrator

Mission Control now includes an approval-gated deterministic orchestrator. It maps a narrow set of supported requests to the four allowlisted local tools, creates a visible plan without executing it, requires explicit approval, and runs one step per click. It supports a two-step notes-to-bullets then text-analysis pipeline, checkpoints successful steps, stops on failure and allows explicit retry. Plans and event history are stored locally and included in the `AgentRuns` workbook sheet. Planning uses deterministic keyword rules—not an LLM—and cannot access shell, arbitrary files, network or deployment tools. Imported unfinished plans require fresh approval.

## Phase 1.5 — Local deterministic tool engine

Mission Control now includes four allowlisted local tools: text analysis, line-to-Markdown-bullets conversion, JSON validation and bounded CSV inspection. Input is limited to 50,000 characters; CSV parsing is limited to a 50,000-character input, with at most 100 data rows inspected, 50 reported headers and a compact 3-row by 12-column preview. Tool runs are saved locally (latest 20), with completed/failed status and workbook export/import. These tools do not use model tokens, network access, arbitrary files or shell execution.

## Next engineering priorities

- Certify production build and mobile/browser behavior on the target Android device.
- Verify real FreeLLMAPI and OmniRoute inference separately from model-catalogue health, including free-tier limits and failure fallback.
- Add PDF text extraction only with a maintained parser, bounded resource use and real fixture tests.
- Add deterministic spreadsheet transformations and workbook round-trip tests.
- Add durable persistence only after selecting and verifying a suitable provider and its terms.
- Build specialist agents only on top of verified tools, explicit permissions and resumable execution state.

## Phase 1.3 — Mission Control

- Added a local-first Mission Control view for creating missions with an outcome and up to 30 actionable steps.
- Supports progress tracking, pause/resume, automatic completion when all steps are checked, reopening when a completed step is unchecked, and deletion.
- Mission state is saved in the same browser local storage as chats.
- Excel export/import now includes a `Missions` sheet with serialized step state.
- This is a task tracker, not an autonomous execution engine. Creating or checking a step does not claim that an agent performed the underlying work. No cloud sync or background execution is implemented yet.

## Phase 1.3 verification

- `node --test`: 13 tests pass, including mission lifecycle and progress logic.
- API and mission utility JavaScript syntax checks: pass.
- Frontend production build and real-device visual QA: pending; do not treat them as passed until executed.

## Phase 1.5 — Local deterministic tools
Mission Control now includes a local tool panel with four allowlisted operations: text analysis, line-to-Markdown-bullets conversion, JSON validation and bounded CSV inspection. Inputs are limited to 50,000 characters; CSV preview is limited to 100 data rows, 50 reported headers and a compact preview of 3 rows by 12 columns. Tool execution uses no AI tokens and makes no network or external changes. The latest 20 tool-run records are saved in browser localStorage and included in workbook import/export (`ToolRuns` sheet). This is not arbitrary code execution, an autonomous agent, cloud persistence or a tamper-proof audit log.

## Phase 1.9 — AI-assisted bounded planning

Mission Control now offers two explicit planning paths:

- **Create local plan:** deterministic intent rules; no provider call.
- **Ask AI to draft plan:** sends the goal and supplied input to a configured server-side OpenAI-compatible gateway. This is an explicit network action and may use provider quota.

The AI planner is not an execution agent. It can propose at most four steps from the existing local allowlist (`text.analyze`, `text.to_bullets`, `json.validate`, `csv.inspect`). The server validates the JSON plan and tool dependencies; the browser validates it again before saving. No model-generated code, shell commands, URLs, or arbitrary tool names are executed. Every accepted plan remains `awaiting_approval`, and local steps still run one per user click.

The planner uses the same server-only gateway environment variables as chat. It does not enable Vercel AI Gateway automatically. If planning fails or the model returns an invalid plan, no tools run and the user can use deterministic planning instead. Since the goal and input are sent to the configured provider when AI-assisted planning is selected, avoid sending secrets or sensitive personal data unless the provider is appropriate for that data.

## Phase 3.2
See `PHASE-3.2-RELEASE-REPORT.md`, `docs/PHASE-3.2-STORAGE.md`, `PHASE-3.2-CONTINUATION-HANDOFF.md`. Run `npm test` (242 tests).


## Phase 3.3 (v0.3.3)
Reliability hardening: safe FileAdapter locking, honest storage capability reporting, session revocation/rotation, CSRF policy, manual provider/model selection in the CORE UI, approval expiry. See PHASE-3.3-RELEASE-REPORT.md and docs/PHASE-3.3-STORAGE.md.
Verify: `npm ci && npm test && npm run build` (the build and browser QA were BLOCKED in the Phase 3.3 environment: npm registry unreachable). On Vercel the default store is per-instance memory: no durability, global idempotency or global logout revocation.

## Phase 3.4 (v0.3.4)
Verification phase: deeper FileAdapter/session/CSRF/lifecycle tests, storage assessment. Build and browser QA remain BLOCKED (registry unreachable). See PHASE-3.4-RELEASE-REPORT.md.
