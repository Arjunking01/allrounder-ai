# ALLROUNDER AI — Phase 3.3 release report

## Baseline
- Phase 3.2 ZIP: 248,113 bytes, SHA-256 `e1d03845a91d7e2f1a23d76b756e46a5ac1e585bf3d0c5776eb52cc12b84f23f` — **PASS** (matches), integrity **PASS**, clean extraction **PASS**, 121 files.
- `npm test` baseline: **242/242 PASS** reproduced.
- `npm ci`: **BLOCKED** — `npm error code ENOTFOUND … getaddrinfo ENOTFOUND registry.npmjs.org` (also "Exit handler never called" from npm). The partial `node_modules` was deleted; no lockfile was invented. `npm run build` (real Vite): **BLOCKED**.

## Verification matrix
| Item | Status |
|---|---|
| Full test suite (`npm test`) | **PASS** 285/285 (242 baseline + 13 FileAdapter + 30 Phase 3.3) |
| FileAdapter slow holder (>5 s), crash recovery, fencing, CAS/nonce/idempotency across real processes | **PASS** |
| Reproduction of the 3.2 lock bug on the untouched adapter | **PASS** (waiter entered at 5007 ms while holder alive) |
| Session logout/rotation/revocation (MemoryAdapter, same process) | **PASS** |
| Session revocation across serverless instances | **NOT PROVIDED** (needs a shared store; reported `process-local`) |
| CSRF policy, content-type, size limits | **PASS** (unit + endpoint) |
| Manual/auto routing, invalid provider/model, no substitution (mock provider) | **PASS** |
| Approval expiry, reject, replay, wrong session/task/args, cancel, reload | **PASS** (mock provider) |
| Live inference smoke test | **NOT TESTED** — no provider credentials in this environment (mock inference is not live inference) |
| Real Vite production build | **BLOCKED** (registry unreachable) |
| `src/main.jsx` JSX syntax parse (prettier/babel) | **PASS** — a parse is NOT a build |
| Browser QA on the real Vite bundle (auth, CORE UI, approvals, overflow, touch targets, tablet layout) | **BLOCKED / NOT TESTED** |
| Physical Android tablet | **NOT TESTED** |
| CORE UI manual-routing controls (React) | **IMPLEMENTED, NOT VERIFIED** (pure logic tested; rendering not) |
| Workspace inspector | **PASS** via existing 3.2 tests, code unchanged; unavailable unless `WORKSPACE_ROOTS` is set (not set on Vercel) |
| Shared storage (global idempotency / approval consumption / revocation) | **NOT IMPLEMENTED** (no approved store; nothing created or bought) |
| Workbook reading | **DISABLED** (unchanged); patched SheetJS not verified |
| Login rate limiting | **NOT APPLIED** — documented, owner action |
| Secret scan of packaged tree | see final report |

## Agents (11)
Implemented and callable through CORE with validated structured output, per-agent token/time budgets, permission boundaries and tests: CORE, Planning, Research (model-based only — **no web search, no retrieved sources**), Coding, Debugging, Verification, Security Guardian. Their output is model output, not independently verified code. **Not implemented:** Knowledge & Memory, Maintenance, Device & Tool Operator. **Blocked:** Data & Excel (patched SheetJS unverified). No placeholders were added.

## Known limitations
See docs/PHASE-3.3-STORAGE.md, SECURITY.md (Phase 3.3 section), docs/LOGIN-RATE-LIMITING.md. In short: on Vercel the default store is per-instance memory, so durability, idempotency, single-use approvals and logout revocation are per-instance only.
