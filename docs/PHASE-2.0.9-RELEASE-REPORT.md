# ALLROUNDER AI — Phase 2.0.9 Release Report

## 1. Starting archive and provenance
`ALLROUNDER-AI-PHASE2.0.8-COMPLETE.zip` — 141,994 bytes, SHA-256 `0db5632f70b53e185b3d4338c0768f0cc55556c18dc169eb57afcafd2c97fc59` (equals the expected hash; re-checked after a session pause), `unzip -t` clean, extracted to a clean directory, original copy kept separately. Baseline reproduced: **129/129** (0 failed, 0 skipped).

## 2. Changes made
| ID | Finding (evidence) | Change |
|---|---|---|
| F1 | **Frontend/backend contract mismatch.** `src/main.jsx` sent the *entire* chat history plus attachment text. The server (`validateChatInput`) rejects >60 messages, >20,000 chars per message, >60,000 total, and `validateRequest` rejects >131,072 bytes. Consequences reproduced by tests: (a) any conversation over 60 messages; (b) any stored assistant reply over 20,000 chars (the server itself allows replies up to 120,000); (c) any prompt+attachment over 20,000 chars (UI allowed 45,000); (d) multi-byte text over the byte limit — all produced a *permanent* HTTP 400/413 on every later send. | New `src/lib/chat-payload.js` (`buildChatPayload`), wired into `send()`. History is windowed newest-first inside all four limits; over-long *older* messages are shortened with a visible marker; if the *latest* prompt+attachment cannot fit it fails **before** any request with a clear message and the prompt/files kept. Nothing about the latest message is silently truncated. The response footer shows "N older message(s) not sent". |
| F2 | `@vitejs/plugin-react` was declared but there was no `vite.config.js`, so the plugin was never used (declared but not connected). | Added minimal `vite.config.js` registering `react()`. **IMPLEMENTED, NOT VERIFIED** (no build possible). |
| F3 | No guard against declared-vs-imported drift. | `test/dependency-consistency-209.test.js`: every bare import in `api/`+`src/` is declared or a Node builtin; every relative import resolves; plugin registered. |

Audit scope: all files in `api/`, `api/_lib/`, `src/`, `src/lib/`, `test/`, `package.json`, `vercel.json`, `.env.example`, `index.html`. Routing, manual-mode, auth and gateway opt-in were re-run (tests) and not changed. No other defect was found; the workbook template and `local-files.js` limits were read, not executed with the real library.

## 3. Dependency installation, lockfile, build — BLOCKED
Node v22.23.5, npm 10.9.9, `engines` `>=18.18`. After the pause I re-checked reachability once: `npm ping` failed, and `curl -I https://registry.npmjs.org/` returned `403 Forbidden (agent proxy: no rule or network setting allows this host)`. So the cause is an **explicit sandbox egress policy**, not DNS flakiness, package configuration or dependency compatibility. I did not try to bypass it. No further install attempts were made. **Lockfile: not generated (none fabricated). `vite build`: not run.** No claim of build success is made.

## 4. SheetJS decision — vulnerable dependency NOT remediated
- Verified (OSV/GHSA record for CVE-2023-30533, fetched this session): prototype pollution, **High (CVSS 7.8)**, npm `xlsx` **< 0.19.3** affected, fixed 0.19.3, triggered "when reading specially crafted files"; export-only workflows are not affected; the npm registry copy has no non-vulnerable version and the patched builds are downloaded from `cdn.sheetjs.com`.
- Verified (SheetJS's own advisory, previous phase): CVE-2024-22363, ReDoS, all releases ≤ **0.20.1** affected, fixed in **0.20.2**.
- Therefore the minimum safe version is **≥ 0.20.2** from the SheetJS CDN. I could not verify the *current* recommended release number, the tarball metadata or its integrity (CDN unreachable; docs page not on the fetch allowlist), so I **did not change `package.json`**. Do not pick a version blind.
- Exposure in this app: `XLSX.read` runs on user-chosen `.xlsx` files in `importWorkbook` and `readChatAttachment`; export (`XLSX.write`) is not affected by CVE-2023-30533. Existing ZIP/sheet/row/column/cell limits and disabled formulas/VBA/styles reduce size abuse but are **not** a fix for either CVE. Single-user, password-gated app lowers likelihood; it does not remove the issue.
- Safe next step: on a networked machine set `"xlsx": "https://cdn.sheetjs.com/xlsx-<ver>/xlsx-<ver>.tgz"` (ver ≥ 0.20.2, taken from SheetJS docs), `npm install` (lockfile records the integrity), then add real-library tests (round trip, malformed, oversize, zip-bomb, template) before committing. Until then: do not open untrusted workbooks.

## 5. Login protection — findings
Verified from Vercel's WAF Rate Limiting documentation (page last updated 2026-08-28):
- Rate limiting is **available on all plans, including Hobby**, but Hobby gets **1 rate-limit rule per project** (within 3 custom rules), keys limited to **IP / JA4**, **fixed window**, window 10 s–10 min, 1,000,000 included allowed requests; the first rule shows a "Rate Limiting Pricing" dialog the owner must review. Counters are **per region**, so the effective limit can exceed the configured number across regions.
- Rules are edited in Dashboard → Firewall and are **published to the project's production deployment**. That is a Production-affecting configuration change, so I did **not** make it and cannot make it from this source; it is an explicit owner decision.
- Suggested rule: Request Path equals `/api/auth-login`, Fixed Window, 60 s window, ~5–10 requests, action 429 (try **Log** first). A per-instance counter in code would not be global in serverless and was not added. No free durable store exists in the architecture.
- In-code hardening from 2.0.8 is unchanged (digest comparison, generic 401, bounded failure delay). **Residual risk: until the owner creates the rule, online brute force of `APP_PASSWORD` is not globally limited; use a long random password.**

## 6. Tests (actual)
`npm test` (node --test): baseline 129 → **140 pass / 0 fail / 0 skipped** (+8 in `chat-payload-209.test.js`, +3 in `dependency-consistency-209.test.js`). The new payload tests assert the produced messages are accepted by the real `validateChatInput` and `validateRequest`, and that the raw histories are rejected. No existing test was edited. All provider behaviour is mocked-`fetch`.

## 7. Browser QA, live inference, Preview
- Browser QA: **NOT TESTED** — the app cannot be built or served without dependencies; no browser run of login, chat, manual/auto, retry, attachments, Excel, backup, planner, or tablet layout occurred. JSX syntax was last checked in 2.0.8 only; `src/main.jsx` changed again this phase (re-checked below).
- Live inference: **NOT TESTED** — no provider credentials in this environment (and none were requested).
- Preview deployment: not attempted (not authorised).

## 8. Remaining blockers
Lockfile/build (egress policy); SheetJS upgrade (needs CDN); browser QA; live inference; owner-side firewall rule.

## 9. Production safety confirmation
No Vercel tool was called, no deployment/variable/domain/alias/project action occurred, no paid service activated, no credentials requested or stored; a regex scan of the final archive found no secrets.
