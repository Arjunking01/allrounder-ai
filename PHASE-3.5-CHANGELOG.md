# Phase 3.5 changelog (v0.3.5)
Base: Phase 3.4 archive (292,749 bytes, SHA-256 1d5cc700…c7a6, 132 files, 306/306 tests reproduced).

## Security / reliability
- `api/_lib/auth.js`: new `checkSession()` with four distinct outcomes (authenticated / invalid / revoked / unavailable). `authenticate()` now FAILS CLOSED when the revocation store throws (was fail-open). `requireSession()` returns 503 `session_verification_unavailable` (+ `Retry-After: 5`) instead of 401 for outages.
- `auth-status`: 503 + `authenticated: null` on outage (never `false`).
- `auth-login`: a presented valid session that cannot be revoked => 503, no new cookie, no rotation claim; success reports `rotation`.
- `auth-logout`: always clears the cookie; returns `cookieCleared`, `revocationRecorded`, `revocation` (`process-local` | `same-host` | `unavailable` | `none`).
- `api/_lib/task-store.js` FileAdapter: removed the time-expiring `.reap` guard. Takeover now records the stale owner token, re-checks it immediately before an atomic rename, verifies what it moved, and undoes a wrong move; fencing refuses commits from displaced holders. Legacy `.reap` directories are ignored and swept. Test hook `afterReapCheck` added.
- Frontend: `unverified` state (retry screen, no sign-out), temporary-error messages on chat/models/CORE, logout notice, 44 px touch targets on touch/tablet/phone widths.

## Tests
- `test/phase-35.test.js` (7), `test/phase-35-fileadapter.test.js` (5); the Phase 3.4 fail-open test was replaced by a fail-closed assertion. Total 318/318.
- `qa/real/` real-bundle browser QA (33 checks).

## Not changed
Workbook reading stays disabled; no new agents; no shared store; no deployment.
