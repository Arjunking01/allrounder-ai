> **Update (4.2n):** the browser QA listed below as NOT RUN was executed in 4.2n (storage 242/242 and six further suites on real Chromium); two ArtifactStore uncertain-outcome gaps were also fixed. See `docs/PHASE-4.2N-REPORT.md`.

# Phase 4.2m report — independent Kimi-patch audit, restore security, artifact accounting (PARTIAL)

**Phase 4.2 remains PARTIAL — NOT CLOSED.** Phase 4.3 has not started. Live Turso: NOT TESTED. Object storage: unselected, `ARTIFACT_BACKEND=object` still fails closed. Browser QA could not be re-run (see §8).

## 1. Provenance
- Baseline: Checkpoint (17), SHA-256 `6c8d5635…c3947` — ZIP PASS, manifest 444/444, `npm test` 896/896 before any change.
- Candidate (patch source only): `Kimi_Agent…zip`, SHA-256 `3e046c44…966d0f2` — ZIP PASS; 432 manifest hashes OK, 12 mismatched (exactly the 12 files it changed), 2 unlisted tests. Its own full suite: 905/909 (4 failures, one a regression of a previously passing test).
- Working tree = Checkpoint (17) + audited changes. The candidate was NOT copied wholesale.

## 2. Change ledger (candidate → decision)
| Item | Decision | Reason |
|---|---|---|
| `store-backup.js` | Accepted | Comment-only; correct nonce statement (task records DO embed approval nonces; `nonce:` markers are not exported). |
| `import-domain.js` | **Modified** | Direction right; implementation rejected genuine data: idempotency statuses (`finished` is never written; real: running/done/awaiting/cancelled/failed), `taskId` may be `null`; unfinished orchestrator runs other than `running` were restorable (see classification doc); duplicated `MISSION_STATES`; no lease-shape check; notification event/severity unvalidated; dangling idempotency records. Kept `cancelled` approval status (real). |
| `artifact-store.js` | **Replaced by a corrected design** | Shared `{count,bytes}` counter: reconcile overwrote it from a stale row snapshot (and, in local mode, even an unpaused reconcile erased in-flight reservations because the row commits last); `fencing` was incremented but never checked; releases decremented by byte count (`Math.max`), not tied to a reservation. Kept: claim records, CAS admission idea, takeover-by-CAS, bounded wait. |
| 9 modified existing tests | Accepted (fixture realism only) | Notification fixtures gained the real shape; `note` event → `completed`; the Turso migration test's mission got `state:'draft'`. **No assertion was weakened or removed.** |
| `phase-42m-backup-approval-security.test.js` | **Rewritten** | Its first test seeded a notification its own validator rejects; it called `importMetadata()` directly. Now drives the real HTTP routes. |
| `phase-42m-artifact-cross-instance.test.js` | Accepted, counter reads adapted to `usageLedger()` | Behavioural assertions unchanged. |

## 3. Backup restore security (P0) — verified
Tests (`MemoryAdapter`, mocked gateway, real HTTP handlers `/api/missions`, `/api/core-task`, `/api/core-action`): export → preview (reports exclusion) → apply → restored lookup / re-sign / approve refused for the original AND a different session; **replay** (pre-approval backup restored into a store without nonce markers cannot re-run an executed approval); consumed/rejected/expired/cancelled history restores inert; tampered tool/args/id/scope/nonce/reason/expiry in resealed bundles stay excluded; crafted identity/shape/owner/nonce/args/duplicate-approval records fail closed (400, nothing written); negative control proves the vulnerability surface when protection is bypassed (isolated, in-memory). **Mutation check:** with the exclusion disabled, the lifecycle, replay and tamper tests fail. Retained: normal approval workflow untouched.
Prefix table: `docs/PHASE-4.2M-PREFIX-CLASSIFICATION.md`.

## 4. Artifact accounting (P1) — design and evidence
Per-mission **reservation ledger** `blobusage:<mission>` (`{v:2, entries:{blobId:{bytes,at,fencing,state}}}`), claim `blobclaim:…` with fencing, **fenced commit** (CAS on the claim naming this blobId + fencing), identity-keyed idempotent release, **merge-only reconcile** (reap only if row dead at fresh read AND entry older than claim TTL; add entries for live rows; re-admit at commit for a reaped slow worker). Drift is only transient **overcount**.
Deterministic barrier tests (`test/phase-42m-artifact-ledger-fencing.test.js`, 14, stable over repeated runs): reconcile parked after scan / before CAS / during in-flight upload; negative control (the stale-snapshot pattern erases a reservation); stale worker (local bytes AND mocked object store) cannot publish, leave bytes or fail the new holder's claim; live claim never stolen; 6×40 B vs 100 B, six unique vs 2 files, six identical → 1 row; definitive failure, uncertain outcome, lost response, exactly-once settlement under double remove, delete+upload+reconcile, legacy-mission bootstrap. **Mutation checks:** disabling the fence fails the 3 stale-worker tests; making reconcile overwrite from the snapshot fails the 3 reconcile tests.
**Environment honesty:** all of this ran on MemoryAdapter wrapped to yield before each atomic op, local filesystem bytes, and the MOCKED object provider. Nothing here proves live Turso/Upstash behaviour; correctness is exactly as strong as those adapters' `putIfAbsent`/`compareAndSet` linearizability, which is NOT verified live.
Known residual: a delete racing an upload's ledger commit can leave a transient phantom entry (overcount) until reconcile reaps it; a legacy `uploading` row without a claim is not treated as a duplicate.

## 5. Owner identity
Unchanged (session-based). Design-only record: `docs/OWNER-IDENTITY-DECISION-RECORD-4.2M.md`. Awaiting owner approval; nothing migrated.

## 6. UI
The import preview wrongly said excluded records were only "active permission grants". It now states each reason in plain words (`summarizeExcluded`), with a drift-guard test.

## 7. Verification (exact commands; all in this sandbox)
| Check | Result |
|---|---|
| `npm ci` | PASS |
| `npm test` (`node --test`) | **926/926** (baseline 896; +30; none removed). Environments: MemoryAdapter, FileAdapter, emulated Turso (SQLite/Hrana emulator), mocked object provider. No live service. |
| `npm run build` | PASS (Vite) |
| `npm audit` / `npm audit --include=dev` | 0 vulnerabilities / 0 vulnerabilities |

## 8. NOT done / blocked
- **Browser QA (storage ×3 viewports, agent-form focus, fullstack, workspace, runpanel): NOT RUN.** No Chromium in the sandbox and the Playwright CDN is outside the allowed network. The 221/221 figure in the 4.2l report belongs to that archive; it is not re-claimed here. The only UI change is one text expression in `StoragePanel.jsx` plus a pure helper; it is covered by unit tests, not by a browser.
- Live Turso, real object storage: not tested (blocked by the owner gate).

## 9. Maturity
Local engineering: restore-security P0 closed and regression-protected; cross-instance artifact accounting correct against a linearizable adapter. Production readiness for multi-instance: **unproven** until the owner runs `npm run live:turso` and decides the object-storage gate.
