# Storage guarantees — Phase 3.3 (supersedes the guarantee table in PHASE-3.2-STORAGE.md)

## What is active
| Deployment | Adapter | Durable | Shared between instances | Idempotency | Approval single-use | Session revocation |
|---|---|---|---|---|---|---|
| Vercel (default, `TASK_STORE` unset) | `MemoryAdapter` | No | No | per instance only | per instance only | process-local (best effort) |
| Self-hosted, `TASK_STORE=file` + `TASK_STORE_DIR` | `FileAdapter` | Yes (local disk, fsync'd atomic rename) | Same host / same directory only | atomic on that host | atomic on that host | same host |
| Shared database / KV | **Not implemented** | — | — | — | — | — |

`TaskStore.info` (returned as `storage` by the CORE endpoints) reports `{ adapter, durable, sharedAcrossInstances, scope: process|same-host|global, globalIdempotency, globalApprovalConsumption, sessionRevocation }`. The UI text is derived from these fields; `globalIdempotency`, `globalApprovalConsumption` and `sessionRevocation:'global'` are true only for an adapter that declares `sharedAcrossInstances === true`. No shipped adapter does.

## No shared store was created
No owner-approved, already-configured shared atomic store exists for this project, and none was created, bought or activated. Vercel Edge Config is read-optimised and has no compare-and-set, so it cannot provide these guarantees and was not used. Browser localStorage is not used for task storage. To obtain global guarantees the owner must approve a store with an atomic conditional write (e.g. Redis `SET NX` / `WATCH`, or a SQL row with a version column) and implement the four-method adapter below.

## Adapter contract (unchanged)
`get(key) -> {value, version}|null`, `putIfAbsent(key, value) -> {ok, version}`, `compareAndSet(key, expectedVersion, value) -> {ok, version}`, `list(prefix, limit)`. Declared properties: `kind`, `durable`, `sharedAcrossInstances` (`false` | `'same-host-only'` | `true`). Additional keys in use: `task:*`, `idem:*`, `nonce:*`, `revoked:*` (session deny-list, new in 3.3). No new adapter method was needed.

## FileAdapter lock design (fixes the Phase 3.2 lock-stealing bug)
Phase 3.2 deleted a lock directory after waiting 5 s, so a *live* but slow holder could be evicted and two writers could be inside the critical section. Reproduced in 3.3 against the untouched 3.2 adapter: a waiter entered at 5007 ms while the holder was alive.

3.3 design:
1. Lock = `mkdir` (atomic) + `owner.json` `{token, pid, host}`.
2. The holder **heartbeats** (touches the lock directory every 1 s). Holding a lock for a long time is never a reason to lose it.
3. A lock is abandoned only if: owner is on this host and its pid is dead (after a short grace); or the heartbeat has been silent `staleMs` (15 s); a same-host owner with a live pid needs `hardStaleMs` (60 s) of silence.
4. Takeover is serialised by a `.reap` guard, re-verifies staleness under the guard, and moves the stale directory aside with an atomic `rename` (never an in-place recursive delete).
5. Release removes the lock only if the owner token is still ours.
6. **Fencing:** before the final `rename` of a write the holder re-checks it still owns the lock; otherwise the write is refused (`lock_lost`).
7. Waiting is bounded (`acquireTimeoutMs`, 30 s): the caller gets `lock_timeout` and never force-enters.
8. Writes: temp file → `fsync` → `rename`; the temp file is removed on any failure; `sweep()` removes orphaned temp files and abandoned locks.

Remaining limitations: local POSIX filesystem only (NFS/SMB and multi-host sharing unsupported); relies on a roughly sane wall clock; a process whose event loop is frozen for more than `staleMs` can lose its lock, and fencing then refuses its commit (the operation fails safely rather than corrupting data). This is same-host coordination, **not** distributed atomicity.

## Tests (test/file-adapter-33.test.js)
Slow holder >5 s (real 6.5 s) with a second adapter instance; regression for the 3.2 bug; bounded wait; SIGKILLed owner recovery (real child process); foreign-host stale lock; fencing; write interruption and temp cleanup; sweep; 5 adapter instances racing; 4 processes × 15 CAS increments (no lost update); 5 processes racing one approval nonce (1 winner); 5 processes racing one idempotency claim (1 winner).

## Phase 3.4 deep review of the FileAdapter (findings)
Reviewed line by line; no mutual-exclusion defect found. Changes: directory `fsync` after the atomic rename (best-effort). New tests: 5 processes taking over abandoned (dead-pid, aged) locks at once with an enter/exit log proving no overlap; a holder with a delayed heartbeat (inside `staleMs`) keeps its lock; a frozen holder (no heartbeat) is replaced and its late commit is refused with `lock_lost`; 6-process contention without overlap.

Residual risks (documented, not fixable without a different primitive):
- **PID reuse:** a dead owner whose pid was reused by an unrelated live process looks alive; it is then recovered only after `hardStaleMs` (60 s) of heartbeat silence. Recovery is delayed, never unsafe.
- **Release window:** release is "check token, then rename". If a holder was already stale and replaced between those two steps, it could move the new holder's lock aside; that new holder is then refused at its fencing check (`lock_lost`, operation fails, no corrupt write). Needs a frozen process >15 s to occur.
- **Clock:** staleness uses wall-clock vs directory mtime. A forward jump larger than ~14 s at the instant between two heartbeats could make a live lock look stale; the fencing check still prevents a double commit. Backward jumps only delay recovery.
- **Filesystem:** requires atomic `mkdir`/`rename` and sane mtimes (local ext4/xfs/APFS/NTFS-like). NFS/SMB/FUSE and cloud-synced folders are unsupported. Different hostnames sharing one volume are treated as foreign hosts (heartbeat rule only).
- `revoked:*` deny-list entries are never pruned (small records, 7-day cookie lifetime makes them useless after expiry); prune manually if the directory grows.
- This is same-host coordination. It is **not** a distributed lock.

## Phase 3.4 shared-store assessment
Read-only inspection of the owner's Vercel account (team `team_t7ZzOHi4hrXcO5XOZyJneBlC`): **no integrations/marketplace stores are installed**, so no already-configured, owner-authorised shared store exists. Nothing was created, connected or purchased and no Production setting was touched. Edge Config is read-optimised with no compare-and-set and is not suitable. A candidate must provide conditional create, CAS on a version, atomic single-winner nonce consumption, TTL, durability and server-only credentials; a plain key-value `GET/SET` without conditional writes does not qualify. `test/phase-34.test.js` contains an adapter conformance suite (contract + concurrency) run against Memory and File; a future shared adapter must pass it before declaring `sharedAcrossInstances: true`.
