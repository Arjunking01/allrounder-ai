# Browser Companion — feasibility findings and implementation decisions (Phase E, 3.9L → updated 3.9L.1)

## 3.9L.1 UPDATE — terms finding changes the design (READ FIRST)
- **Claude (claude.ai):** retrieved versions of Anthropic's Consumer Terms of Service prohibit accessing the services through automated or non-human means (a bot, script or otherwise) except via an Anthropic API key or where Anthropic explicitly permits it; they also prohibit bypassing protective measures. A content script that fills the composer or reads responses is script access. **Therefore Claude is now MANUAL-HANDOFF ONLY, enforced in code** (`PROVIDERS.claude.automation = RESTRICTED_BY_TERMS`; the server refuses `companion_assisted` for it; the extension no longer loads on claude.ai). Only the versions that could be retrieved were read, and terms change — read the current text yourself. If you want automated Claude use, the terms-compliant route is the Anthropic API.
- **Grok / ChatGPT / Gemini:** terms for scripted use were **not verified** (status `TERMS_NOT_VERIFIED`). Assisted mode needs your explicit `termsAcknowledged` per task; I make no claim that it is permitted.
- **Manual handoff (default for every provider):** the approved prompt is stored with its SHA-256; you copy it yourself, use the site yourself, and paste the answer back; it is saved as `user_pasted`, **unverified**, with an audit entry. No script touches the site.
- **Server-enforced origin:** for every assisted-mode state that asserts the companion is on the site (ready…collected) the server rejects a missing or different `pageOrigin` (exact match; `https://claude.ai.evil.example` or `http://` variants fail). **Audit trail:** `browser_job_audit` returns approval and every event with actor, origin and hashes (never prompt/result text).
- Still NOT tested on any live site or real extension install; Android unchanged (below).

# (original 3.9L findings follow)

Status legend: PASS (mocked/static) · NOT TESTED · BLOCKED · PARTIAL. **No live site, logged-in account or real browser extension run was available in this session, so nothing below is live-verified.**

## What exists (prototype v0.1, `companion/`)
A Manifest-V3 desktop-Chromium extension that is **human-in-the-loop by design**:
1. You approve a browser task **inside ALLROUNDER AI** (provider + exact prompt; the server stores the prompt's SHA-256; secret-like prompts are refused).
2. In the popup you load approved tasks, open the AI site tab you are already signed in to, and click **1 · Insert prompt**. The content script fills the composer and re-hashes what it inserted; the server rejects the step if the hash differs from the approved prompt.
3. **You press Send yourself** (the extension never clicks Send/submit), then click **2** and, when the answer is finished, **3 · Collect**. The visible response is posted back and stored in the mission as **UNVERIFIED** output (`source: browser_companion`; the server cannot prove which model/account produced it).
4. If the page shows a CAPTCHA, login/MFA, or a usage limit, the companion **stops**: CAPTCHA/login → `needs_user`; limit → `waiting_for_external_service` (mission checkpoint saved, prompt preserved, resume later). It never solves, logs in, retries in a loop, or switches accounts.

Server pieces: `src/lib/browser-jobs.js` (provider registry, state machine, block detection), `api/_lib/browser-jobs.js` (store), `/api/missions` actions `browser_job_create|list|report|cancel` (no new serverless function was added; the project was recorded at 12 functions). Tests: `test/phase-e-browser.test.js` (7, MOCKED + static extension checks).

## Findings
| Question | Finding | Status |
|---|---|---|
| Does the extension work on **Android tablet Chrome**? | Stock Chrome for Android has **no official extension support** per 2026 reporting; Google has been building a separate "desktop Android" Chrome with extensions (aimed at Chromebook-class devices). Some other Android browsers support extensions (e.g. Vivaldi 8.2 added it in Sept 2026; Firefox/Edge/forks have for longer). Whether *this* MV3 package installs and runs in any of them on *your* tablet is unknown. | NOT TESTED — do not assume |
| PWA on the tablet | Remains the reliable primary interface (approve tasks, view results, download releases). It cannot control other sites or native apps. | PASS (existing) |
| Claude / Grok / ChatGPT / Gemini web UIs | Selectors in `content.js` are **guesses**, unverified, and will break when sites change; on any doubt the companion reports `needs_user`. Whether each provider's terms permit assisted interaction with a consumer account was **not verified** — read each provider's current terms before use. The design therefore keeps a human on every send and never evades limits. | NOT TESTED / terms UNVERIFIED |
| Auth between extension and app | Prototype calls `/api/missions` with `credentials: 'include'`. Whether the session cookie (SameSite) is attached to extension-origin requests is **unverified**; fallback is a scoped, revocable companion token — that is a credential change and needs your approval. | NOT TESTED / DECISION REQUIRED |
| Background operation | Not promised on any platform. State is persisted server-side per step so work resumes after interruption. | by design |
| Files | Job records carry approved file *references* (path + sha256). The prototype inserts the prompt text only; it does not upload files to sites. | NOT BUILT |

## Decisions
- Semi-automatic first (user presses Send). Full automation is deferred until selectors are verified on a real logged-in desktop session and terms are checked.
- Unknown-state → stop and hand control to the user. False positives of block detection (e.g. an answer that says "try again later") stop automation; that is the intended safe failure.
- Instagram/Grok outreach and public publishing are **not** wired to this channel; those are Level-2/3 actions and need their own approval gate (Phase F).

## To test next (needs you)
Load `companion/` unpacked in desktop Chrome (`chrome://extensions` → Developer mode → Load unpacked), sign in to one provider, create a task in a mission, and run steps 1–3. Report which selectors fail. For Android: try one extension-capable browser and report install/run results.
