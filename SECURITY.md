# Security and privacy notes

## CURRENT STATUS (Phase 3.6, v0.3.6) — read this first

> Only this section describes the current implementation. Everything below the horizontal rule is a **historical record** kept for audit trail; where it conflicts with this section, this section wins.

- **Agents/tools**: seven agents are callable through CORE (CORE, Planning, Research, Coding, Debugging, Verification, Security Guardian). Knowledge & Memory, Maintenance and Device & Tool Operator are not implemented; Data & Excel is blocked. The only real tool is the read-only workspace inspector (list / read one text file / literal search). No shell, writes, deletes, network or device control exist.
- **Approvals**: sensitive tool use needs a single-use approval bound to the exact arguments and to the session that created the task. Single-use is enforced **within the active storage scope** only (process-local for memory, same-host for the file adapter). There is no shared store, so no global nonce or idempotency guarantee.
- **Session verification is fail-closed**: an unavailable revocation store yields 503 `session_verification_unavailable`; no protected action runs. Login with an unrevocable presented session is refused; logout always clears the cookie but reports honestly whether revocation was recorded and with what scope (`process-local`, `same-host`, `unavailable`, `none`).
- **Revocation scope**: default memory adapter = this server process only. A copied cookie can remain valid on other Vercel instances until it expires (7 days). Not fixed by fail-closed.
- **Storage durability**: FileAdapter is same-host only (no NFS/SMB, no multi-host); lock takeover is identity-verified and fenced, directory fsync is best-effort; power-loss durability is not guaranteed.
- **Workbook reading is disabled** and no parser is installed. The vulnerable `xlsx@0.18.5` (CVE-2023-30533 / CVE-2024-22363) was removed in Phase 4.2j; export uses the write-only `src/lib/workbook-writer.js`. Re-enable reading only after a patched parser is selected, provenance-verified and tested.
- **Login protection** is a fixed failure delay only; there is no global rate limit or lockout on serverless.
- **QA status (Phase 3.6)**: touch-target rule is 44 CSS px (`style.css` Phase 3.6 block, enforced by `qa/real/qa.mjs` and unit tests); real-bundle browser QA is portable (`qa/real/README.md`) and reports BLOCKED, never PASS, when Playwright/Chromium/the production bundle is unavailable. Physical Android tablet: NOT TESTED.
- **SheetJS**: official SheetJS CE >= 0.20.2 could not be retrieved or verified in Phase 3.6 (no registry access); upgrade BLOCKED, workbook reading stays disabled at every call site.
- **Production**: this release must not be deployed to Production, nor Production env vars/domains/firewall changed, without the owner's explicit decision.
- Provider keys live only in server environment variables; never put secrets in chat, source or the ZIP.

---

# HISTORICAL RECORD — SUPERSEDED, NOT THE CURRENT IMPLEMENTATION

> Sections below describe earlier phases (pre-3.5 and the Phase 3.3/3.4 audit notes). They are preserved for history only. In particular, any statement below that workbooks can be read/imported, that attachments include `.xlsx`, that there are four local tools, or that session verification may fail open **is superseded**: today workbook reading is disabled, session verification is fail-closed (503 `session_verification_unavailable`), the only real tool is the read-only workspace inspector, and seven agents are callable through CORE.

## Earlier notes (historical — superseded where noted)

- Never commit `.env`, `.env.local`, provider API keys, passwords, session secrets or private user workbooks.
- Set a unique `APP_PASSWORD` and a cryptographically random `SESSION_SECRET` (32+ characters) before running the app.
- Keep provider credentials in server-side environment variables only. Do not place them in Vite variables, frontend source, chat messages or exported workbooks.
- Vercel AI Gateway is disabled unless `ENABLE_VERCEL_AI_GATEWAY=true` is explicitly set. Review billing before opting in.
- Use a trusted HTTPS OpenAI-compatible gateway. Never expose an unauthenticated local gateway to the public internet.
- Use Vercel deployment protection as an additional layer. The login route still needs edge-level rate limiting / firewall protection before public production use; same-origin checks and serverless function code are not a substitute for brute-force controls.
- Chat history and extracted attachment context are stored in browser local storage. Export backups regularly and avoid placing highly sensitive information in the workspace until encrypted durable storage is designed.
- Attachment content is untrusted input. The app labels it as reference data, bounds extraction and does not execute file contents. **[SUPERSEDED: `.xlsx` reading is now disabled]** Supported formats were UTF-8 text/code and modern `.xlsx`; PDF, DOCX, images and archives are unsupported.
- **[SUPERSEDED: workbook reading is disabled]** Workbook import is untrusted. It performs ZIP preflight, bounds archive/sheet/cell sizes, sanitizes imported attachment context and revalidates agent plans. Imported unfinished agent plans require fresh approval.
- **[SUPERSEDED: see current status]** Agent execution was restricted to four deterministic local tools. There is no arbitrary shell execution, model-generated code execution, remote file access or autonomous external action.
- The current source is a recovery reconstruction from Phase 1.9, not a recovered copy of the unavailable Phase 2.0 local checkpoint. Review `docs/PHASE-2.0-VERIFICATION.md` before treating it as production-ready.


## Phase 3.3 — sessions, CSRF, storage (historical record; fail-closed behaviour was added later and is current)

**Session lifecycle.** Cookie = HMAC-SHA256 signed `{v,iat,exp,sid}`; HttpOnly; Path=/; SameSite=Lax; Max-Age 7 days; Secure in production (one helper, `cookieHeader`, tested). Every authenticated endpoint now uses `requireSession` (signature + expiry + revocation check). **Logout** revokes the session id in the active task store *and* clears the cookie. **Login rotates**: a new `sid` is always issued and a session presented with the login request is revoked; a failed login revokes nothing. Tasks and approvals stay bound to the `sid` that created them, so old/other sessions cannot read, approve or cancel them.

**What revocation can and cannot guarantee.** The deny-list lives in the active adapter: `process-local` on the default Vercel MemoryAdapter (a copied cookie can still work on another serverless instance until it expires in ≤7 days), `same-host` with FileAdapter, `global` only with a real shared store (none exists in this build). `POST /api/auth-logout` returns `revocation: <scope>` and the UI must not claim more. Revocation is fail-open if the store cannot be read (signature/expiry still apply).

**CSRF policy** (`api/_lib/request.js`): `Sec-Fetch-Site` other than `same-origin`/`none` → 403 (even with no Origin); Origin present → must parse and match Host (`null`/garbage/other site → 403); Origin absent → treated as a non-browser client (no ambient cookies) and accepted unless `REQUIRE_ORIGIN=1`; state-changing requests with a non-JSON Content-Type → 415; size limits → 413. Residual risk: a very old browser that sends neither `Origin` nor `Sec-Fetch-Site` on a cross-site POST is only blocked by the JSON content-type rule and SameSite=Lax.

**Approvals** bind the exact tool, arguments, task, scope, session, approval id and expiry; pending approvals are expired lazily on every read (no background job exists), the task becomes `blocked`, and expired/rejected/consumed/cancelled approvals cannot execute. Single-use holds within the adapter boundary (see docs/PHASE-3.3-STORAGE.md).

**Workbook reading** remains disabled and parser-less (4.2j: `xlsx` removed from the dependency tree; no patched parser was substituted).

## Phase 3.4 audit result (historical record)
Audited sessions and CSRF against the real handlers (tests in `test/phase-34.test.js`): unauthenticated, forged-signature or expired cookies can never revoke any session (`revokeCurrentSession` only acts on a signature- and expiry-valid cookie, and only on that cookie's own sid); a successful login always issues a fresh sid and revokes only the session it presented; a failed login or a forged cookie revokes nothing; all six authenticated endpoints (core-task GET/POST, core-action, models, chat, agent-plan) reject missing/forged/expired/revoked sessions; CSRF checks run before authentication or work on every state-changing endpoint; GET requests to `/api/models` are not origin-checked (safe method, response not readable cross-origin). Revocation scope is unchanged: process-local on the Vercel default. Logout in the UI does not claim global revocation.


## Phase 3.9J — file pipeline controls
Uploaded archives are untrusted and never executed. Storage is per-owner/per-mission with generated blob ids (user filenames never form paths), resolve-inside-root checks, symlink refusal, quotas, checksum verify on write/read, no file contents in logs or mission JSON. Credentials (.env, keys, credential-like content) are excluded from working copies, release archives and manifests. Bytes are host-local; see docs/FILE-WORKSPACE.md for limits.

## 3.9L
- `pdfjs-dist` is pinned to 4.10.38 and invoked with eval disabled and page/time/size caps; PDFs are read as text only.
- CORE-generated content is applied only from the server-held task record after you review its checksums; provenance ≠ verification.
- The browser companion requests no credentials/cookies and never sends on your behalf; it stops at login, MFA, CAPTCHA and usage limits.
- **Backup restore (4.2m)**: a restore never reactivates execution authority. Tasks with pending approvals, active grants, live mission leases, unfinished orchestrator runs and live idempotency claims are excluded and reported in the preview; every exported prefix is domain-validated. Backups are integrity-checked, **not authenticated** (see `docs/PHASE-4.2M-PREFIX-CLASSIFICATION.md`).
- **Artifact accounting under uncertain adapter outcomes (4.2n)**: quota may transiently OVERcount after a lost response (reaped by `reconcile()` after the claim TTL) but must never undercount a live row; a lost response on a row commit keeps the reservation; every reservation is settled by `blobId`, exactly once.
