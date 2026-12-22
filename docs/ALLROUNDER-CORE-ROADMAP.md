# ALLROUNDER CORE — Engineering roadmap

## Product objective
Build a private, provider-independent personal AI operating system. Models are replaceable reasoning services; the user's projects, files, task history, deterministic tools and knowledge remain under the user's control.

## Non-negotiable product boundaries
- ALLROUNDER AI is the agent workspace. ALLROUNDER HELPER and artistic.Aura remain separate products and data domains.
- No provider quota bypass, account pooling that violates provider terms, or claims of unlimited free inference.
- No paid provider is enabled implicitly. Vercel AI Gateway is opt-in (`ENABLE_VERCEL_AI_GATEWAY=true`).
- Never expose provider credentials to browser code or public repositories.
- Never execute arbitrary shell commands or deploy production changes without explicit approval and an isolated, auditable execution environment.
- An agent must report what it actually did. A plan is not a completed action; a successful health check is not proof of successful inference.

## Target architecture

### 1. Experience layer
- Mobile-first workspace UI.
- Assistant mode for ordinary conversation.
- Agent mode for multi-step missions, with visible plan, status, tool activity, checkpoints and final report.
- Workspace-scoped chat, files, notes and permissions.

### 2. Orchestrator
- Convert a request into a bounded task graph.
- Route specialist subtasks to Research, Coding, Data, Knowledge or Maintenance agents.
- Enforce step, time, context and spend budgets.
- Persist task state and resume interrupted work.
- Require approval for external side effects: sending, publishing, committing, deleting, deploying or spending money.

### 3. Model adapter layer
- OpenAI-compatible adapter for FreeLLMAPI, OmniRoute and other user-authorized gateways.
- Provider/model capability registry (chat, tools, JSON output, vision, context size) based on tested behavior, not labels alone.
- Health, inference success, latency, quota and cooldown are distinct signals.
- Fallback only across configured models the user is authorized to use.
- No implicit Vercel AI Gateway usage; opt-in only.

### 4. Tool layer
- Research: web search, source capture, citation validation and report generation.
- Data: CSV/XLSX read, transform, validate and export.
- Files: explicit upload, type/size validation, safe text extraction and provenance.
- Coding: repository inspection, isolated patch generation, tests and diff review.
- Maintenance: dependency and project health checks, with proposed changes rather than silent upgrades.
- Deterministic tools should handle repeatable work without consuming model tokens.

### 5. Knowledge and persistence
- Database-backed users, workspaces, projects, tasks, events, messages, files and knowledge records.
- Workspace-level access boundaries and provenance for every stored fact.
- Export and backup/restore from the beginning.
- Do not treat browser localStorage as durable cloud persistence.

### 6. Reliability and governance
- Task event log, idempotency keys, retry policy and resumable checkpoints.
- Strict tool allowlists and validated schemas.
- Approval gates for irreversible or externally visible actions.
- Per-task token/request/time budgets and cost visibility.
- Audit log for tool calls, changed files and deployment actions.
- Automated unit, integration, security and responsive UI tests.

## Delivery sequence
1. **Baseline certification:** install dependencies, production build, API/auth tests, workbook round-trip tests, browser/mobile smoke tests. Record current behavior before modifications.
2. **Safety and routing:** make paid gateways opt-in, add provider diagnostics and bounded fallback, protect request sizes and secrets.
3. **Mission control:** task records, event timeline, cancellation, retry and resume. First storage adapter may be browser-local, clearly labelled as device-local.
4. **Deterministic tools:** spreadsheet and structured-data operations, safe file parsing and export.
5. **Research agent:** current web retrieval, source provenance, claim/source mapping and report export.
6. **Knowledge layer:** durable database, workspace separation, import/export and backup.
7. **Coding agent:** GitHub repository access, branch-based changes, tests, diff review and approval before merge/deploy.
8. **Maintenance agent:** scheduled checks only after permissions, budgets and notifications are explicit.
9. **Release hardening:** load, security, mobile and recovery tests; complete source ZIP; deployment only after verification.

## Current source checkpoint — Phase 2.0.1 routing reliability candidate
The retained source archive is the Phase 2.0 Routing-Hardened recovery candidate, rebuilt from the available Phase 1.9 archive rather than recovered from the unavailable historical `9a1ed80` checkpoint. It includes a React/Vite UI, password-gated Vercel API, browser-local chat history, bounded text/code and XLSX attachment extraction, attachment-aware workbook backup/import, Mission Control, four deterministic local tools, approval-gated local orchestration, and constrained AI-assisted plan drafting. Phase 2.0.1 adds live-catalogue filtering against configured model allowlists, provider-round-robin fallback, truthful catalogue/inference status, and additional routing tests. It remains a recovery/development candidate: production build, real browser/mobile QA, login rate limiting, durable persistence and live provider inference are not certified. It does not include a research agent, GitHub coding agent, shell access, general-purpose external tools or autonomous execution.

## Phase 1.2 changes in this checkpoint
- Provider configuration is centralised and gateway URLs are validated.
- Chat requests have role, count and text-size validation; automatic inference is limited to four attempts with bounded per-model timeouts.
- Provider error details are sanitised; model catalogue reachability is not misrepresented as successful inference.
- Session-cookie parsing is stricter and private API responses are marked no-store.
- Ten dependency-free Node tests cover the new routing, validation and session rules.

## Phase 1.1 changes in this checkpoint
- Vercel AI Gateway is no longer automatically selected just because an OIDC token is present. It requires explicit `ENABLE_VERCEL_AI_GATEWAY=true`.
- Example priorities now put FreeLLMAPI and OmniRoute ahead of the optional Vercel gateway.
- This is a safety default, not proof that either gateway is reachable or free; actual inference and quotas must be tested separately.

## Phase 1.4 status — Mission activity history
- Mission records now retain bounded timestamped lifecycle events in localStorage.
- UI exposes recent activity; workbook import/export preserves the event data.
- This is not a tamper-proof audit log, cloud persistence, or autonomous tool execution.
- Next engineering target: explicit task execution states, idempotent run records, pause/cancel/retry semantics, and a deterministic tool registry. Keep actual tool execution disabled until sandbox and approval boundaries exist.


## Phase 1.7 status — safe local text-file ingestion
- Browser-local reader accepts UTF-8 `.txt`, `.md`, `.json` and `.csv` only; 50 KB byte bound, extension/MIME allowlist and binary rejection.
- File bytes are not sent to server/provider by this feature. PDF, DOCX, XLSX and image extraction are not included.

## Phase 1.6 status — bounded local orchestrator
- Deterministic planner supports text analysis, bullet conversion, JSON validation and CSV inspection; it rejects unsupported requests rather than guessing.
- Plan creation is non-executing. Explicit approval is required, then one allowlisted tool runs per user click. Successful steps checkpoint; failures stop the run and require explicit retry.
- The notes-to-bullets then text-analysis pipeline passes prior-step output forward.
- Plans persist locally and export/import through `AgentRuns`; unfinished imported plans require fresh approval.
- This is not LLM planning, external tool access, shell execution, cloud persistence or unattended autonomy.

## Phase 1.5 status — deterministic local tools
- Four allowlisted browser-local tools are available from Mission Control. Inputs and outputs are bounded; no shell, network or arbitrary code execution exists.
- Tool runs have explicit completed/failed states and the latest 20 records persist in localStorage and workbook export/import.
- Next target: expand tested deterministic file/data operations and complete browser/mobile certification before introducing any model-driven tool planning.
