# Phase 4.2l Report — C2 preview-binding repair, C3 concurrency, domain validation (2026-12-12)

**Status: PARTIAL checkpoint. Phase 4.2 NOT closed. Phase 4.3 not started.** All tests are MOCKED/EMULATED; nothing here was tested against live Turso, object storage, FreeLLMAPI or a device.

## 1. Source
Checkpoint (16): 10,197,987 bytes, SHA-256 `b9db908e01075f1ee8ccba889a46f0d32c3ddb4af019fa2b343726b2a42ec2ec`; `unzip -t` PASS; 472 entries (452 files, 20 dirs); manifest 451/451; no unlisted or missing files; no node_modules/dist/.git/.env.

## 2. C2 — defects and repair
| Defect (reproduced via `storagePost()` + MemoryAdapter) | Result |
|---|---|
| A. Same conflict key, record changed after preview: import returned 200 and overwrote the newer value (4.2k compared only the key list) | FIXED: snapshot of key + version + canonical value hash is bound |
| B. Missing/invalid `expectedConflicts` skipped the guard entirely | FIXED: every `approveOverwrite` needs a valid token; client list ignored; legacy test removed |
| C. (new) Without approval, a record that became a conflict between validation and planning was overwritten | FIXED: plan re-check returns `conflicts_need_approval`, no journal |

Design (`api/_lib/import-preview.js`, `store-backup.js`, `storage-actions.js`): preview issues an HMAC token (key derived from `SESSION_SECRET`, stateless, valid on any instance sharing the secret) binding owner, bundle SHA-256, snapshot hash, 10 min expiry. Apply verifies signature/owner/bundle/expiry, re-reads, compares at validation AND at plan time, then CAS protects the mutation. Rejections write no journal and no data. Replay after success is refused (snapshot changed). No `SESSION_SECRET` means no token and no overwrite (fail closed). The token holds hashes only, no record values. UI sends the token and shows counts by kind, never contents.

Tests: `phase-42l-preview-binding.test.js` (29; cases 1-13 at both the internal function and the API boundary, plus plan-window, no-approval race, no-secret, no-value-leak, snapshot-hash properties). Mutation controls: removing both snapshot checks, making the token optional, removing the plan re-check or the no-approval guard each fail tests.

### Domain validation (`api/_lib/import-domain.js`, `phase-42l-import-domain.test.js`, 9 tests)
Findings: a bundle checksum proves integrity not authenticity, and `grant:`/`skill:`/`task:` records carry privilege.
- `grant:` (Level-2 pre-authorisation): previously restorable with any expiry/cap, revoked grants revivable, sent-history resettable. Now: createGrant limits enforced (id, template + hash, channel, cap 1-20, TTL <= 168 h, strict fields, sent history shape); an ACTIVE grant is excluded and listed in the preview (re-create it with explicit approval); revoked/expired grants restore byte-for-byte.
- `skill:`: previously a record could carry `core_policy`, replace a built-in core policy, claim `validated`, or hide unsafe text in archived versions/proposals. Now: protected/core ids and kinds refused; same deterministic no-credentials / no-policy-tampering checks as approval, applied to body, versions and proposals. Real lifecycles still restore (false-positive test).
- `task:` pending approvals: expiry cannot exceed the real approval TTL (+60 s). During testing my first validator read the wrong field (`approvals` instead of `task.approvals`); fixed and tested against the real shape.
- Excluded records are part of the approved snapshot.
Residual: `mission:`, `orun:`, `notif:`, `idem:`, `mission-import:` get ownership/key checks only. Export is verbatim (includes your content, grant templates, approval nonces); treat backup files as private.

### Export enumeration
`mission:`/`task:` are scanned globally before owner filtering, so a very large store can make export fail at the scan cap. Classification: availability limitation (fails loudly, never truncates). Fix needs an owner-keyed index (storage layout change): NOT done in 4.2l; not a closure blocker for a single-owner install.

## 3. C3 — ArtifactStore
Reproduced the two recorded limitations; both were stronger than described (concurrency fully bypassed quota): 6 x 40 B against a 100 B limit stored 240 B; 6 uploads against a 2-file limit stored 6; 6 identical uploads stored 6 rows. Fix: per-mission critical section around usage read, duplicate check, version assignment and the metadata intent row (local mode: whole upload; object mode: until the intent row exists, so slow transfers are not serialised). After: 2 / 2 / 1. `phase-42l-artifact-concurrency.test.js` (10 tests, local + mocked object provider; removing the lock fails 6).
Remaining: the lock is per server process. Two instances sharing one metadata store can still overshoot a quota or store a duplicate (needs an atomic usage counter / dup marker; larger change, not attempted). Object storage unchanged: no provider, `ARTIFACT_BACKEND=object` fails closed, a mocked provider is not an integration. The six 4.2k findings and their tests are intact (full suite green).

## 4. Stable owner identity (NOT implemented; owner approval required)
Current: `auth.js` mints a random `sid` per login and every storage owner is that `sid`. After logout or expiry the next login owns nothing: missions, tasks, grants, skills, artifacts and backups of the earlier login are unreachable, and a backup restores only inside the login that exported it (`owner_mismatch`). **Cross-login backup/restore is NOT ready.**
Recommended design: introduce `ownerId` (random 128-bit, created once, stored as a record in the durable DB, e.g. `owner:primary`; NOT derived from the password) and keep `sessionId` only for session expiry/revocation. Session cookie carries both; storage and ownership use `ownerId`; approvals stay bound to `sessionId` + mission. Single-owner scope: the password holder is the owner.
Migration: (1) add the ownerId record and read it at login with no data change; (2) write an owner-ALIAS map (old session ids -> ownerId) that reads honour, instead of rewriting records; (3) optional, owner-approved, journaled re-key of old records using the existing write-ahead journal and rollback; (4) never auto-run.
Backups: new bundles carry `ownerId`; existing session-owned bundles stay importable only through an explicit owner-approved alias step (the preview shows it). The preview token already binds the owner, so it carries over unchanged.
Rollback: drop the alias map and the ownerId record; old behaviour is unchanged because no data is rewritten in step 2.
Environment: none new if the ownerId lives in the durable DB (Turso). Multi-instance: ownerId in a shared DB is consistent across instances; with the memory adapter it would diverge, so it must require a durable store.
Open decision for the owner: approve this design, and approve whether step 3 is wanted.

## 5. Dependencies and security
`@vitejs/plugin-react` moved from dependencies to devDependencies (used only by `vite.config.js` and the build; no `api/` import; Vite is already a devDependency and builds on Vercel). Lockfile diff is only 112 `"dev": true` flags. `npm ci` PASS, tests, build, `npm audit` and `--include=dev` all 0 vulnerabilities after the move. Vite 6.4.6, esbuild 0.25.12, no `xlsx`, workbook reading still disabled, write-only exporter kept. Excel compatibility: NOT TESTED.

## 6. Phase 4.2 acceptance
Original gate (`PHASE-4.2C-REPORT.md`): "acceptance needs object storage, browser QA, full build, live Turso evidence." No later owner decision changes this; the 4.2k reading (fail-closed unselected object storage is sufficient) was not adopted without owner approval.
| Criterion | Status |
|---|---|
| Full build | MET (Vite 6.4.6) |
| Tests | MET: 896/896 (MOCKED/EMULATED) |
| Production-bundle browser QA | MET: storage 221/221 x3 viewports, focus 9/9 (EMULATED Turso) |
| C2 review + newly found defects fixed | MET for this scope; residuals listed above |
| C3 review | MET in-process; cross-instance quota/duplicate NOT MET (documented) |
| Audit | MET: 0 / 0 |
| Live Turso | BLOCKED / NOT TESTED (`npm run live:turso`: NOT RUN, no env) |
| Object storage | NOT MET: no provider; OWNER DECISION REQUIRED (not forced) |
| Stable owner identity | NOT MET (design only) |
Decision: Phase 4.2 stays PARTIAL.

## 7. Live vs mocked
Live-tested: nothing external. Emulated: Turso (Hrana/SQLite emulator). Mocked: Upstash REST, object provider, providers. Not tested: FreeLLMAPI inference, Android/device, Excel.

## 8. Product maturity
| Capability | State |
|---|---|
| Live CORE inference through FreeLLMAPI | NOT TESTED (adapters IMPLEMENTED, mocked) |
| Separate model roles collaborating and verifying | PARTIAL: orchestration and deterministic verification IMPLEMENTED, mocked; no live evidence |
| Mission storage across logins / instances | NOT READY (session-owned; Turso adapter IMPLEMENTED, EMULATED, not live) |
| Backup restore after a new login | NOT READY (owner identity) |
| Artifact bytes globally durable | NOT IMPLEMENTED (local is same-host; object backend fails closed) |
| Project agent edits/tests uploaded project | PARTIAL: bounded read/edit tools with approvals, mocked |
| Arbitrary builds/tests in an isolated sandbox | NOT IMPLEMENTED |
| Android tablet / native apps | BLOCKED / NOT IMPLEMENTED |
| Verified research with saved sources | NOT IMPLEMENTED (model-based only) |
| Safe for important real-world missions | NO. Suitable for controlled testing of non-critical missions only |

## 9. Cleanup ledger
Removed 15 generated PNGs under `qa/storage-smoke/out/screens/` (1,737,509 bytes uncompressed; superseded: regenerated by `npm run qa:storage-smoke`, read by nothing; `results.json` 51/51 kept; the 4.2f/4.2g reports mention them as history). Nothing moved elsewhere. Kept: `qa/real/screenshots/` (current production-bundle evidence, regenerated this run), all tests, lockfile, all reports, all `FILE-INVENTORY-*.txt` (no consolidation done). Old handoff content moved verbatim to `docs/CONTINUATION-HANDOFF-HISTORY.md`.
| File | SHA-256 (first 16) |
|---|---|
| `1280x900-1-list.png` | `a68f9ffebb8a58e6…` |
| `1280x900-2-preview.png` | `4d50a6a086938b31…` |
| `1280x900-3-recovered.png` | `9ed37799d79e610b…` |
| `1280x900-4-dialog.png` | `1cae0ece19693170…` |
| `1280x900-5-rolledback.png` | `d382bdcda103ea67…` |
| `390x844-1-list.png` | `280eea3dfd49dfce…` |
| `390x844-2-preview.png` | `dc38cf3393716286…` |
| `390x844-3-recovered.png` | `9dad902628f495be…` |
| `390x844-4-dialog.png` | `01d948fefd3cf1f1…` |
| `390x844-5-rolledback.png` | `bb5b7ba64c7fe168…` |
| `800x1280-1-list.png` | `0c7be8a948b0fe7d…` |
| `800x1280-2-preview.png` | `ecac31a13e8a8b38…` |
| `800x1280-3-recovered.png` | `36a7d31eef7f2c89…` |
| `800x1280-4-dialog.png` | `f9051004458cbe7c…` |
| `800x1280-5-rolledback.png` | `95004cec93113a5a…` |

## 10. Commands run
`unzip -t`; manifest verification; `npm ci`; `npm test` (896/896); `npm run build`; `npm audit`; `npm audit --include=dev`; `npm run live:turso` (NOT RUN); `python3 qa/real/qa-storage.py` (221/221, after updating two assertions to the new preview wording with identical count/overwrite checks); `python3 qa/real/qa-focus-agent-form.py` (9/9). Other QA scripts (fullstack, workspace, runpanel) were NOT re-run in 4.2l.
