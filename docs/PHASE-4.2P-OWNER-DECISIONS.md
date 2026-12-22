# Phase 4.2p — Owner Decisions & Architecture Blueprint (2026-12-18, PARTIAL)

**Phase 4.2 status: PARTIAL — NOT CLOSED** (only live Turso verification remains open; object storage is formally deferred by owner decision).
**Source baseline:** Checkpoint 20 (`ALLROUNDER-AI-CONTINUATION-CHECKPOINT-20-PHASE-4.2-PARTIAL.zip`, 8,963,864 bytes, SHA-256 `05e7b9f091bbb4d9e965d389ae31536979da90e6a1b6d45e7f093f8a5b48ebcf`, manifest 460/460 verified).
**Production code changes in 4.2p:** NONE (`api/`, `src/`, `test/`, `package.json`, `package-lock.json` are byte-for-byte identical to Checkpoint 20; this session ran in an offline Node 18.20.4 VM where `npm ci`, Vite build, and Node 22 `zlib.crc32` tests could not execute, so no unverified code edits were introduced).

## 1. Owner Decisions Recorded (2026-12-18)

| Decision Item | Owner Decision | Implementation Effect |
|---|---|---|
| **Live Turso** | Database created and credentials saved by owner; live verification script **NOT RUN YET** | Still **BLOCKED / NOT TESTED**. Owner must run `npm run live:turso` locally against the disposable Turso DB and share only PASS/FAIL lines. |
| **Object Storage Gate** | **DEFER** — prefer local storage (`ARTIFACT_BACKEND=local`); no paid or unnecessary providers | Updates Phase 4.2 gate: object storage is formally deferred. Keep `ARTIFACT_BACKEND=object` fail-closed. Revisit only if continuous multi-host agent runs strictly require a high-free-limit zero-cost store. |
| **Front-Door Auth & Owner Identity** | Owner wants **Username + Password** login (matching Vercel env) and removal of unnecessary internal lockouts/friction | **Approved for next coding session:** (a) add optional `APP_USERNAME` alongside `APP_PASSWORD` in `api/auth-login.js` + login UI (backward-compatible when `APP_USERNAME` is unset); (b) implement **Stable `ownerId`** (`docs/OWNER-IDENTITY-DECISION-RECORD-4.2M.md`) so re-login never locks the owner out of missions/backups; (c) keep core security boundaries intact (secret redaction, fail-closed auth, no arbitrary shell, Level-3 confirmation for destructive/external actions) while keeping Level-1 agent work friction-free. |
| **Next Engineering Priority** | **Multi-Model Chain-of-Thought Orchestration** + **Termux / Built-in Browser Tablet Execution** | See `docs/PHASE-NEXT-MULTI-MODEL-AND-TERMUX-BLUEPRINT.md` for the exact implementation plan once live Turso passes. |

## 2. Updated Phase 4.2 Closure Gate
With Object Storage formally deferred by owner decision on 2026-12-18, only **one** blocker remains to close Phase 4.2:
1. Owner runs `npm run live:turso` on the disposable Turso DB (`14 passed, 0 failed`).
