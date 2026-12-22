# Phase 1.9 — AI-assisted bounded planning

## Implemented
- Added authenticated `POST /api/agent-plan` endpoint.
- Reuses configured OpenAI-compatible gateways; Vercel AI Gateway remains opt-in.
- Adds an explicit AI-assisted planning action alongside deterministic local planning.
- Sends goal/input as untrusted data in a constrained planner prompt.
- Validates strict JSON output, max four steps, tool allowlist and valid `previous_text` dependencies.
- Revalidates the server response in the browser before creating an `awaiting_approval` run.
- Preserves planning mode/provider/model metadata through workbook restoration.
- AI planner does not execute tools; execution remains locally allowlisted, approval-gated and one step per click.

## Security boundaries
- AI-assisted planning sends the provided goal and input to the configured provider only after the user explicitly selects the AI planning button.
- Model output cannot introduce tools, shell access, file-system writes, network actions or deployment operations.
- Provider credentials remain server-side.
- Invalid model output fails closed; no tools are executed.

## Verification
- Node built-in tests cover plan schema validation, invalid requests, authenticated provider request, credential non-disclosure, unsupported tool rejection and browser-side revalidation.
- Full browser build and real provider inference require dependency installation and live provider credentials; these are not established by unit tests.

## Phase 2.0 recovery implementation (rebuilt from the verified Phase 1.9 archive)

This implementation is a new recovery branch based on the available Phase 1.9 source archive. It is **not** the unavailable local checkpoint `9a1ed80`; no claim is made that its exact source history was recovered.

- Added browser-side chat attachment extraction for bounded UTF-8 text/code files and modern `.xlsx` workbooks. PDF, DOCX, images, legacy Excel and archives remain unsupported.
- Attachment content is labelled as untrusted reference data, bounded to 45,000 combined characters, stored in local chat history, and included in workbook backups.
- Failed attachment/chat sends restore the prompt and selected File objects; the pending user message is removed so retrying does not duplicate it.
- Workbook backups now export attachment metadata and extracted context. Imports validate ZIP/XLSX structure before parsing, bound sheet dimensions/cells, sanitize attachment context, and deduplicate chats and nested records by stable IDs.
- Restored agent runs continue to require fresh approval through the existing restore validator.
- Added same-origin and JSON-body size checks to chat, planning, login and logout POST endpoints.
- Added bounded streaming JSON reads for upstream model responses and an overall inference deadline for chat fallback attempts.
- Added CSP and additional browser security headers. Vercel AI Gateway remains opt-in.
- Added tests for attachment extraction, request validation, bounded upstream JSON and idempotent backup merges.

### Verification status

- Node test suite: 57 tests passed, 0 failed; see `docs/PHASE-2.0-VERIFICATION.md`.
- JSX parser/transpile check: run with the installed global TypeScript compiler.
- Full Vite production build and real browser/mobile QA remain dependent on successful dependency installation and must not be treated as passed until run.
