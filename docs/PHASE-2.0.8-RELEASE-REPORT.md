# ALLROUNDER AI — Phase 2.0.8 Release Report

## 1. Starting archive and provenance
- Input for this phase: only the instruction text was attached; the Phase 2.0.7 ZIP was taken from this same working session (`ALLROUNDER-AI-PHASE2.0.7-COMPLETE.zip`).
- Verified: 130,535 bytes, SHA-256 `9eb918120dd5c637caccfc7a10463c3e9f131965e6717b384b4b7c5db3da2d85` (equals the reported hash), `unzip -t` clean, extracted to a clean directory, original preserved separately. Baseline reproduced: **104/104**.
- Provenance: 2.0.7 was built on the 2.0.5 archive. **Phase 2.0.6 was never merged or inherited**; its discovery fix was independently implemented in 2.0.7 (confirmed by inspecting `discoverProviderStatus`, which contains the invalid-JSON/schema/empty handling, and by tests).

## 2. Source audit findings (traced through code)
| ID | Finding | Action |
|---|---|---|
| E1 | The 4-attempt cap was applied to a pre-sliced list, so a provider skipped after a 401/402 silently reduced the real number of attempts. | Cap now counts executed inference calls (`executed`, `MAX_ATTEMPTS=4`); candidate pool is 12; skipped candidates don't consume attempts. Tests added. |
| E2 | Frontend treated any `/api/chat` 401 as session expiry. In practice `chat.js` never returns an upstream 401 (provider 401 → HTTP 502 with `attempts[].kind=http_401`), but nothing made this explicit. | `requireAuth` 401 now has `code:"session_required"`; frontend signs out only on that code. Test asserts provider 401 → 502. |
| E3 | Login compared passwords only after an early length check (length leak via timing) and had no failure friction. | Fixed-length HMAC digest comparison + `LOGIN_FAILURE_DELAY_MS` (default 400 ms, max 2000). |

No other defects found in the 2.0.7 execution paths reviewed (chat, models, agent-plan, gateway, auth, frontend send/Settings).

## 3. Catalogue failure matrix — certification
`catalogueFallbackPolicy` implementation matches the reported 2.0.7 table exactly (verified by the status-by-status tests, which assert both labels and actual candidate lists). Policy **kept**, not changed.

What the **source** establishes (all providers share one code path): catalogue (`GET {base}/models`) and inference (`POST {base}/chat/completions`) are distinct endpoints on the same base URL and use the **same bearer key** — hence 401/402/403 on the catalogue exclude the provider (credentials/permission demonstrably rejected). What the source **cannot** establish and I did not verify against provider documentation: whether any given provider's catalogue permissions differ from inference, whether its 404/405/501 mean "no catalogue route" or "wrong base URL", and whether its 429 covers catalogue, inference or both. Because of that uncertainty the fallback is deliberately narrow: only models the owner explicitly listed in `*_MODELS`, labelled `configured_allowlist_offline` / `verified:false`, never "live", bounded by the 4-call cap, and a wrong base URL fails fast at inference with a classified error (manual mode never substitutes). Owners who prefer strictness can leave `*_MODELS` empty (no fallback possible) or edit the one function.

## 4. Routing behaviour (certified by integration tests, mocked fetch)
- Bound: **max 4 upstream inference calls per user request** (not per provider/model). Discovery is separate: one `/models` call per provider, in parallel, 4.5 s timeout. Overall deadline 55 s; per-call timeout 3–15 s.
- Order: verified tier first, then unverified; round-robin across providers inside a tier; de-duplicated per (provider, model). A healthy verified model on the second provider is reached on attempt 2 (tested).
- Exclusion: 401/402 exclude the provider for the rest of the request; 403 is model-scoped; 429/5xx/timeout/network/malformed/empty/oversized responses just move on.
- Manual: one call to the exact provider/model for every error category (401, 402, 403, 429, 500, timeout, network, invalid JSON, empty, oversized — 10 tests), even when another provider is healthy.
- Response reports actual provider/model, `catalogueVerified`, `inferenceVerified`.

## 5. Security findings
- **Gateway opt-in**: unchanged and re-tested; only exact `'true'` activates; default false; no paid fallback.
- **Login protection**: the app is serverless (Vercel functions) — instances do not share memory, so an in-memory attempt counter would give unreliable, bypassable protection and none was added or claimed. The architecture has no durable free store (no database/KV). Implemented only what is sound: constant-time digest comparison, uniform generic 401 (no user/length oracle), per-request failure delay (raises cost per sequential attempt but **does not stop parallel attempts**). **Remaining risk: online brute force of `APP_PASSWORD` is not globally limited.** Recommended owner action: add a Vercel Firewall rate-limiting rule on `/api/auth-login` (plan availability/limits not verified here) and use a long random password (≥16 chars).
- Other controls re-checked and unchanged: HMAC sessions (HttpOnly, SameSite=Lax, Secure in production), same-origin check, request/response size limits, sanitized errors, server-only keys. Pattern scan: no secrets.

## 6. SheetJS (`xlsx@^0.18.5`) findings
Sources consulted (web, this session): NVD/GitLab/OSV listings and SheetJS's own advisory page.
- **CVE-2023-30533** — prototype pollution when reading a crafted workbook; fixed in 0.19.3 (per the SheetJS issue "Publish 0.19.3 to npmjs.org to fix CVE-2023-30533").
- **CVE-2024-22363** — ReDoS; per SheetJS advisory, all releases up to and including 0.20.1 are affected, fixed in 0.20.2.
- Patched releases are distributed from `cdn.sheetjs.com`; the npm registry copy stays at 0.18.5 (as of these sources). I could not re-query the registry (offline).
- **Reachability: yes.** `XLSX.read` is called in `importWorkbook` (user-supplied backup workbooks) and via `readChatAttachment` (user-attached `.xlsx`). Mitigations already present: ZIP container pre-inspection (20 MB file / 100 MB uncompressed / 1000 entries / 20 sheets / 20k rows / 100 cols / 500k cells), `cellFormula/cellHTML/cellStyles/bookVBA` off. These bound size but **do not eliminate** parser-level pollution/ReDoS, and I did not verify whether they block the specific triggers. Input is limited to the owner's own files (single-user, password-gated), which lowers exposure.
- **Upgrade not performed.** A safe upgrade means switching `package.json` to a `https://cdn.sheetjs.com/xlsx-<ver>/xlsx-<ver>.tgz` URL; that needs network access, a lockfile with integrity hashes, and import/export/malformed/oversize round-trip tests against the real library, none of which can run here (no `node_modules`; registry/CDN unreachable). Changing the dependency blind would violate the no-unverified-change rule. The advisories remain **open and unmitigated beyond the bounds above**.

## 7. Dependency installation, lockfile, build
- Environment: Node v22.23.5, npm 10.9.9; `engines` `>=18.18` (added in 2.0.7).
- Command this session: `npm ping` → network error (same cause as 2.0.7: `ENOTFOUND registry.npmjs.org`; Bash network access is disabled for this account). Not repeated further.
- **Lockfile: NOT generated. `vite build`: NOT run — BLOCKED.** Syntax checks and unit tests are not a production build.

## 8. Tests
`npm test` (node --test): baseline **104**, new **25** (`test/hardening-208.test.js`), final **129 pass / 0 fail / 0 skipped**. No existing test was changed or weakened in this phase. Not testable here: workbook round-trip with the real SheetJS (no `node_modules`), prompt/attachment restoration in the real UI (no browser), `Secure` cookie flag under real Vercel runtime.

## 9. Preview readiness
No Vercel tool was called; Production untouched. Owner steps: (1) networked machine: `npm install && npm test && npm run build`, commit `package-lock.json`; (2) set `APP_PASSWORD`, `SESSION_SECRET`, provider variables on the **Preview** environment only; keep `ENABLE_VERCEL_AI_GATEWAY=false`; (3) deploy Preview; (4) open Settings, check statuses, send an auto-mode prompt; (5) add the Firewall rate-limit rule. Live inference is unproven until step 4 succeeds.

## 10. Remaining blockers
Lockfile/build; SheetJS upgrade decision and tests; live inference; browser/tablet QA; global login rate limiting (platform rule needed).
