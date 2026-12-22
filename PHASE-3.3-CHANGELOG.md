# Phase 3.3 changelog (v0.3.3)

**Fixed**
- `FileAdapter` lock-stealing race (Phase 3.2 removed a lock after 5 s even if its holder was alive). Replaced by owner-token locks with heartbeat, guarded stale takeover, fencing before commit, bounded wait, fsync'd atomic writes, temp/lock sweep. See docs/PHASE-3.3-STORAGE.md.
- Manual routing errors: an unavailable provider/model now fails fast with `400 provider_unavailable | model_unavailable` before any task is created (previously a 200 task with failed agents).
- Pending approvals now expire on read and on submit; the task becomes `blocked`; stale cards are not actionable after reload.

**Added**
- Session revocation (deny-list in the active adapter), logout revocation, login rotation, `requireSession` on all authenticated endpoints, `cookieHeader` helper, `iat`/`v` in the cookie.
- CSRF policy: `Sec-Fetch-Site` check, optional `REQUIRE_ORIGIN=1`, JSON content-type enforcement (415).
- `TaskStore.info` capability fields: `scope`, `globalApprovalConsumption`, `sessionRevocation`.
- CORE UI: Smart auto / manual provider + model pickers, refresh, loading/error/notice states, routing label per task, Task id on approval card.
- Client helpers `fetchModelCatalogue`, `routingSelection`, `reconcileSelection`.
- Tests: `test/file-adapter-33.test.js` (13), `test/phase-33.test.js` (30). `test-support/fa-child.mjs` (child process for multi-process tests).

**Test change (disclosed):** `phase-32` "store: honest capability report" now expects the three added `info` fields; the four 3.2 fields are unchanged.

**Unchanged on purpose:** workbook reading disabled (`xlsx@0.18.5`), shared provider routing, workspace inspector, normal chat routing, Production/Vercel configuration.
