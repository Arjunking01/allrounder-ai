// Task storage abstraction (Phase 3.2).
//
// Layers:
//   KV adapter  : get / putIfAbsent / compareAndSet / list   (the ONLY place atomicity is implemented)
//   TaskStore   : tasks, idempotency claims, single-use nonces, ownership, stale recovery
//
// Adapters shipped:
//   MemoryAdapter : per-process. NOT durable, NOT shared between serverless instances.
//   FileAdapter   : durable on a local/self-hosted disk, atomic across processes sharing that directory
//                   (lock directory + atomic rename). NOT suitable for Vercel serverless (ephemeral, per-instance FS).
//
// No shared network store (database/KV) is configured in this project, and none is purchased or created here.
// Therefore global (cross-instance) idempotency / single-use on Vercel is NOT provided by this build.
// To get it, implement the 4-method adapter below against an owner-approved store (see docs/PHASE-3.2-STORAGE.md).
import { guardAdapter } from './storage-guard.js';
import { upstashFromEnv } from './upstash-adapter.js';
import { tursoFromEnv } from './turso-adapter.js';
import { mkdir, readFile, writeFile, rename, rm, readdir, stat, utimes, open } from 'node:fs/promises';
import { hostname } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { redactDeep } from '../../src/lib/agents/guardian.js';

export class MemoryAdapter {
  kind = 'memory'; durable = false; sharedAcrossInstances = false;
  #m = new Map();
  async get(key) { const r = this.#m.get(key); return r ? { value: structuredClone(r.value), version: r.version } : null; }
  async putIfAbsent(key, value) { if (this.#m.has(key)) return { ok: false }; this.#m.set(key, { value: structuredClone(value), version: 1 }); return { ok: true, version: 1 }; }
  async compareAndSet(key, expectedVersion, value) {
    const r = this.#m.get(key); if (!r || r.version !== expectedVersion) return { ok: false };
    this.#m.set(key, { value: structuredClone(value), version: r.version + 1 }); return { ok: true, version: r.version + 1 };
  }
  async deleteIfVersion(key, expectedVersion) { const r = this.#m.get(key); if (!r || r.version !== expectedVersion) return { ok: false }; this.#m.delete(key); return { ok: true }; }
  /** Independent record count for a prefix (used by export to detect a silently dropped page). */
  async count(prefix) { let n = 0; for (const k of this.#m.keys()) if (k.startsWith(prefix)) n++; return n; }
  /** Deterministic key order. `after` (a key previously returned; '' = from the start) continues a listing for complete pagination. */
  async list(prefix, limit = 200, { after = null } = {}) { const keys = [...this.#m.keys()].filter(k => k.startsWith(prefix) && (after == null || k > after)).sort().slice(0, limit); return keys.map(k => { const r = this.#m.get(k); return { key: k, value: structuredClone(r.value), version: r.version }; }); }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const HOST = hostname();
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/**
 * FileAdapter — durable on ONE host's disk; mutual exclusion across processes/instances sharing that directory.
 *
 * Lock design (Phase 3.3, replaces the 3.2 "delete the lock after 5 s" scheme which could let two writers in at once):
 *  - A lock is a directory created with mkdir (atomic). Inside it, `owner.json` holds { token, pid, host }.
 *  - The HOLDER heartbeats: it refreshes the lock directory's mtime every `heartbeatMs` for as long as it holds the lock.
 *    A slow operation therefore keeps its lock indefinitely. Time spent holding is NOT a reason to lose the lock.
 *  - A lock is only considered abandoned when (a) its owner is on this host and that pid no longer exists, or
 *    (b) its heartbeat has been silent for `staleMs` (default 15 s = 15 missed beats; a live process cannot miss that many
 *    unless its event loop is blocked for 15 s). A same-host owner whose pid is alive is only taken over after `hardStaleMs`.
 *  - Takeover (Phase 3.5) has no separate guard: the reaper re-checks the stale owner token right before an atomic rename, verifies what it moved, and undoes a wrong move; fencing stops any displaced holder.
 *    The stale directory is moved aside with an atomic rename, never recursively deleted in place.
 *  - Release only removes a lock whose owner token is still ours. Before the final rename of a write, the holder re-checks that it
 *    still owns the lock (fencing); if ownership was lost the write is refused with code 'lock_lost'.
 *  - Waiting is bounded by `acquireTimeoutMs`; on timeout the caller gets code 'lock_timeout' (it NEVER force-enters).
 * Limits: assumes a local POSIX filesystem with working mkdir/rename atomicity and a roughly monotonic wall clock. Network
 * filesystems (NFS/SMB) and multi-host sharing are NOT supported. A process whose event loop is frozen longer than `staleMs`
 * could lose its lock; the fencing check detects this before the write is committed.
 */
export class FileAdapter {
  kind = 'file'; durable = true; sharedAcrossInstances = 'same-host-only';
  constructor(dir, opts = {}) {
    if (!dir) throw new Error('FileAdapter requires a directory.');
    this.dir = dir;
    this.heartbeatMs = opts.heartbeatMs ?? 1000;
    this.staleMs = opts.staleMs ?? 15000;
    this.hardStaleMs = opts.hardStaleMs ?? this.staleMs * 4;
    this.acquireTimeoutMs = opts.acquireTimeoutMs ?? 30000;
    this.tmpMaxAgeMs = opts.tmpMaxAgeMs ?? 60000;
    this.afterReapCheck = opts.afterReapCheck || null; // test hook: runs after a reaper decided a lock is stale, before it removes it
    this.beforeCommit = opts.beforeCommit || null; // test hook: runs inside the critical section before the write is committed
  }
  #path(key) { return join(this.dir, createHash('sha256').update(key).digest('hex') + '.json'); }
  async #readOwner(lock) { try { return JSON.parse(await readFile(join(lock, 'owner.json'), 'utf8')); } catch { return null; } }
  async #isStale(lock) {
    let st; try { st = await stat(lock); } catch { return { stale: false, gone: true }; }
    const age = Date.now() - st.mtimeMs; const owner = await this.#readOwner(lock);
    if (!owner) return { stale: age > this.staleMs, owner: null, token: null };   // still initialising, or a crash before owner.json was written
    if (owner.host === HOST && Number.isInteger(owner.pid)) {
      if (!pidAlive(owner.pid)) return { stale: age > Math.min(this.staleMs, 1000), owner, token: owner.token }; // dead pid: short grace for a clean release
      return { stale: age > this.hardStaleMs, owner, token: owner.token };
    }
    return { stale: age > this.staleMs, owner, token: owner.token };
  }
  /** Take over ONE stale lock generation. No separate guard directory (a guard can itself go stale while its reaper is merely paused).
   *  Safety comes from identity, not timing: the reaper (1) records the owner token it judged stale, (2) re-checks that exact token and
   *  staleness immediately before the atomic rename (only one reaper can win the rename), and (3) verifies the directory it actually moved
   *  is that same stale generation; if a live replacement was displaced it is put back, and if that is impossible the displaced holder is
   *  stopped by the commit-time ownership check (fencing: `lock_lost`). A live holder is never evicted merely because time passed. */
  /** A reap guard is stale only on evidence: same-host owner with a dead pid, an uninitialised guard older than staleMs, or (hard limit) older than hardStaleMs.
   *  A guard owned by a LIVE process is never removed merely because it is slow. */
  async #guardStale(guard) {
    let st; try { st = await stat(guard); } catch { return false; }
    const age = Date.now() - st.mtimeMs; const owner = await this.#readOwner(guard);
    if (!owner) return age > this.staleMs;
    if (owner.host === HOST && Number.isInteger(owner.pid)) return pidAlive(owner.pid) ? age > this.hardStaleMs : age > Math.min(this.staleMs, 1000);
    return age > this.staleMs;
  }
  async #reap(lock) {
    // Phase 3.9E/F: reapers are mutually exclusive via an exclusive guard directory carrying an owner token. The holder re-verifies its token
    // immediately before the rename (fencing), so a guard that was taken over while the holder was paused makes the holder ABORT instead of displacing a lock.
    const guard = `${lock}.reap`; const token = randomBytes(12).toString('hex');
    try { await mkdir(guard); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (await this.#guardStale(guard)) await this.#removeGuardIf(guard, null).catch(() => {});
      return false;
    }
    try { await writeFile(join(guard, 'owner.json'), JSON.stringify({ token, pid: process.pid, host: HOST, at: Date.now() })); }
    catch { await rm(guard, { recursive: true, force: true }).catch(() => {}); return false; }
    const holds = async () => (await this.#readOwner(guard))?.token === token;
    try { return await this.#reapGuarded(lock, holds); } finally { if (await holds()) await rm(guard, { recursive: true, force: true }).catch(() => {}); }
  }
  /** Remove a guard only if it is still the same stale generation we judged (token pinned when known). */
  async #removeGuardIf(guard) {
    const before = await this.#readOwner(guard); if (!(await this.#guardStale(guard))) return;
    const aside = `${guard}.dead-${randomBytes(4).toString('hex')}`; await rename(guard, aside);
    const moved = await this.#readOwner(aside); if ((moved?.token ?? null) !== (before?.token ?? null)) { try { await rename(aside, guard); } catch { /* re-taken */ } return; }
    await rm(aside, { recursive: true, force: true });
  }
  async #reapGuarded(lock, holds = async () => true) {
    const first = await this.#isStale(lock); if (!first.stale) return false;
    if (this.afterReapCheck) await this.afterReapCheck(lock);   // test hook: simulates a reaper that is paused after deciding
    const again = await this.#isStale(lock);
    if (!again.stale || (again.token ?? null) !== (first.token ?? null)) return false;   // a different (live) generation took the path
    if (!(await holds())) return false;   // fencing: our guard was taken over while we were paused — do not touch the lock
    const aside = `${lock}.stale-${randomBytes(4).toString('hex')}`;
    try { await rename(lock, aside); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
    const moved = await this.#isStale(aside);
    if (!moved.stale || (moved.token ?? null) !== (first.token ?? null)) {   // raced with a release+reacquire: undo
      try { await rename(aside, lock); } catch { /* path re-taken; the displaced holder is refused at commit */ }
      return false;
    }
    await rm(aside, { recursive: true, force: true }).catch(() => {});
    return true;
  }
  async #acquire(key) {
    await mkdir(this.dir, { recursive: true });
    const lock = this.#path(key) + '.lock'; const started = Date.now(); const token = randomBytes(12).toString('hex');
    for (;;) {
      try {
        await mkdir(lock);
        try { await writeFile(join(lock, 'owner.json'), JSON.stringify({ token, pid: process.pid, host: HOST, at: Date.now() })); }
        catch (e) {
          if (e.code === 'ENOENT') { await sleep(2 + Math.floor(Math.random() * 6)); continue; } // our fresh lock was displaced before owner.json was written: do NOT rm (the path may now be someone else's live lock); just retry
          await rm(lock, { recursive: true, force: true }).catch(() => {}); throw e;
        }
        return { lock, token };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        const s = await this.#isStale(lock);
        if (s.stale) {
          if (await this.#reap(lock)) continue;
          if (Date.now() - started > this.acquireTimeoutMs) throw Object.assign(new Error('Storage lock timeout: a stale lock could not be reaped (reaper guard busy).'), { code: 'lock_timeout' }); // liveness: never spin forever behind a busy guard
          await sleep(2 + Math.floor(Math.random() * 6)); continue;
        }
        if (Date.now() - started > this.acquireTimeoutMs) throw Object.assign(new Error('Storage lock timeout: another operation is still holding this key.'), { code: 'lock_timeout' });
        await sleep(2 + Math.floor(Math.random() * 6));
      }
    }
  }
  async #owns(h) { const o = await this.#readOwner(h.lock); return Boolean(o && o.token === h.token); }
  async #release(h) {
    try { if (await this.#owns(h)) { const aside = `${h.lock}.rel-${randomBytes(4).toString('hex')}`; await rename(h.lock, aside); await rm(aside, { recursive: true, force: true }); } } catch { /* already gone */ }
  }
  async #locked(key, fn) {
    const h = await this.#acquire(key); h.lost = false;
    const beat = setInterval(() => { utimes(h.lock, new Date(), new Date()).catch(() => { h.lost = true; }); }, this.heartbeatMs); beat.unref?.();
    try { return await fn(h); } finally { clearInterval(beat); await this.#release(h); }
  }
  async #read(key) { try { return JSON.parse(await readFile(this.#path(key), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
  async #write(key, rec, h) {
    const p = this.#path(key); const tmp = `${p}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      const fh = await open(tmp, 'w'); try { await fh.writeFile(JSON.stringify(rec)); await fh.sync(); } finally { await fh.close(); }
      if (this.beforeCommit) await this.beforeCommit(key);
      if (h.lost || !(await this.#owns(h))) throw Object.assign(new Error('Storage lock was lost before commit; write refused.'), { code: 'lock_lost' });
      await rename(tmp, p);
      await this.#syncDir();
    } catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e; }
  }
  /** Best-effort fsync of the directory so the rename itself survives power loss (not supported on every platform/filesystem). */
  async #syncDir() { try { const d = await open(this.dir, 'r'); try { await d.sync(); } finally { await d.close(); } } catch { /* unsupported: durability of the rename is then up to the OS */ } }
  /** Remove orphaned temp files and abandoned lock directories older than their limits. Safe to call at any time. */
  async sweep() {
    let names = []; try { names = await readdir(this.dir); } catch { return { removed: 0 }; }
    let removed = 0;
    for (const n of names) {
      const full = join(this.dir, n);
      try {
        const st = await stat(full); const age = Date.now() - st.mtimeMs;
        if (n.endsWith('.tmp') && age > this.tmpMaxAgeMs) { await rm(full, { force: true }); removed++; }
        else if ((/\.lock\.(stale|rel)-/.test(n) || n.endsWith('.lock.reap')) && age > this.tmpMaxAgeMs) { await rm(full, { recursive: true, force: true }); removed++; }
        else if (n.endsWith('.lock') && (await this.#isStale(full)).stale) { if (await this.#reap(full)) removed++; }
      } catch { /* raced with another process */ }
    }
    return { removed };
  }
  async get(key) { const r = await this.#read(key); return r ? { value: r.value, version: r.version } : null; }
  async putIfAbsent(key, value) { return this.#locked(key, async h => { if (await this.#read(key)) return { ok: false }; await this.#write(key, { key, value, version: 1 }, h); return { ok: true, version: 1 }; }); }
  async compareAndSet(key, expectedVersion, value) { return this.#locked(key, async h => { const r = await this.#read(key); if (!r || r.version !== expectedVersion) return { ok: false }; await this.#write(key, { key, value, version: r.version + 1 }, h); return { ok: true, version: r.version + 1 }; }); }
  async list(prefix, limit = 200, { after = null } = {}) {
    let names = []; try { names = await readdir(this.dir); } catch { return []; }
    const out = [];
    for (const n of names) {
      if (!n.endsWith('.json')) continue;
      try { const r = JSON.parse(await readFile(join(this.dir, n), 'utf8')); if (r.key?.startsWith(prefix) && (after == null || r.key > after)) out.push({ key: r.key, value: r.value, version: r.version }); } catch { /* skip partial */ }
    }
    out.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0)); return out.slice(0, limit); // file names are hashes, so ordered paging needs the full directory read
  }
}

const TERMINAL = ['completed', 'failed', 'cancelled'];
export const LEASE_MS = 70000; // > Vercel maxDuration (60s) + margin: a "running" task older than this is presumed interrupted.
const MAX_TASK_BYTES = 150000;

/** Store only what the product needs; never controllers, tokens, raw context or secrets. */
export function serializeTask(task) {
  const t = redactDeep({
    id: task.id, request: String(task.request).slice(0, 500), category: task.category, risk: task.risk, agents: task.agents, plan: task.plan, state: task.state,
    budget: task.budget, results: task.results || [], verification: task.verification || [], finalOutput: task.finalOutput ?? null,
    approvals: (task.approvals || []).map(a => ({ id: a.id, toolId: a.toolId, args: a.args, agent: a.agent, reason: a.reason, consequences: a.consequences, expiresAt: a.expiresAt, status: a.status, nonce: a.nonce, taskId: a.taskId, scope: a.scope })),
    toolCalls: task.toolCalls || [], warnings: task.warnings || [], history: task.history || [], createdAt: task.createdAt, workspace: task.workspace || null,
    lease: task.lease || null, toolExecuted: Boolean(task.toolExecuted), routing: task.routing || null, explanation: String(task.explanation || '').slice(0, 600), idemKey: task.idemKey || null, resume: task.resume || null, cancelReason: task.cancelReason || null, project: task.project || null,
    audit: (task.audit || []).slice(-40), report: task.report || null, waves: task.waves || [], corrections: task.corrections || [], understanding: task.understanding || null, reconciled: Boolean(task.reconciled)
  });
  if (JSON.stringify(t).length > MAX_TASK_BYTES) { t.results = t.results.map(r => ({ agent: r.agent, status: r.status, error: r.error })); t.finalOutput = { message: 'Result too large to store in full.' }; }
  return t;
}

export class TaskStore {
  constructor(adapter) { this.a = adapter; }
  /** Honest capability report. `global*` is true ONLY for an adapter that declares sharedAcrossInstances === true (a real shared store). */
  get info() {
    const shared = this.a.sharedAcrossInstances; const global = shared === true;
    const scope = global ? 'global' : shared === 'same-host-only' ? 'same-host' : 'process';
    return { adapter: this.a.kind, durable: this.a.durable, sharedAcrossInstances: shared, scope, globalIdempotency: global, globalApprovalConsumption: global, sessionRevocation: global ? 'global' : scope === 'same-host' ? 'same-host' : 'process-local' };
  }

  // ---- ownership-enforced tasks ----
  async createTask(owner, task) {
    if (!owner) throw new Error('owner required');
    const rec = { owner, task: serializeTask(task) };
    const r = await this.a.putIfAbsent(`task:${task.id}`, rec);
    if (!r.ok) throw Object.assign(new Error('Task id already exists.'), { code: 'conflict' });
    return { ...rec.task, _version: r.version };
  }
  async getTask(owner, id) { const r = await this.a.get(`task:${id}`); if (!r || r.value.owner !== owner) return null; return { ...r.value.task, _version: r.version }; }
  /** Optimistic concurrency: mutate(task) runs on a fresh copy; retried on version conflict. mutate may throw to abort. A terminal task cannot be changed except to attach nothing. */
  async mutateTask(owner, id, mutate, { retries = 6 } = {}) {
    for (let i = 0; i <= retries; i++) {
      const r = await this.a.get(`task:${id}`);
      if (!r || r.value.owner !== owner) throw Object.assign(new Error('Task not found.'), { code: 'not_found' });
      const next = structuredClone(r.value.task);
      const out = await mutate(next);
      if (out === false) return { ok: false, task: r.value.task };
      const w = await this.a.compareAndSet(`task:${id}`, r.version, { owner, task: serializeTask(next) });
      if (w.ok) return { ok: true, task: next, version: w.version };
    }
    throw Object.assign(new Error('Concurrent update conflict.'), { code: 'conflict' });
  }
  async listTasks(owner, limit = 30) {
    const rows = (await this.a.list('task:', 500)).filter(r => r.value.owner === owner).map(r => r.value.task);
    return rows.sort((x, y) => y.createdAt - x.createdAt).slice(0, limit);
  }
  isTerminal(task) { return TERMINAL.includes(task.state); }

  // ---- idempotency (atomic claim) ----
  #ik(owner, key) { return `idem:${owner}:${key}`; }
  async claim(owner, key, taskId, { now = Date.now(), leaseMs = LEASE_MS } = {}) {
    const rec = { taskId, status: 'running', leaseUntil: now + leaseMs, attempts: 1 };
    const r = await this.a.putIfAbsent(this.#ik(owner, key), rec);
    return r.ok ? { claimed: true, record: rec } : { claimed: false, record: (await this.a.get(this.#ik(owner, key)))?.value };
  }
  async finish(owner, key, status, { now = Date.now(), taskId } = {}) {
    for (let i = 0; i < 4; i++) { const r = await this.a.get(this.#ik(owner, key)); if (!r) return false; if ((await this.a.compareAndSet(this.#ik(owner, key), r.version, { ...r.value, ...(taskId ? { taskId } : {}), status, finishedAt: now, ...(status === 'running' ? { leaseUntil: now + LEASE_MS } : {}) })).ok) return true; }
    return false;
  }
  /** Atomically take over a stale-running or failed claim. Only ONE caller can win (CAS). */
  async reclaim(owner, key, newTaskId, { now = Date.now(), leaseMs = LEASE_MS } = {}) {
    const r = await this.a.get(this.#ik(owner, key)); if (!r) return { reclaimed: false };
    const v = r.value;
    const stale = v.status === 'running' && v.leaseUntil <= now;
    if (!stale && v.status !== 'failed') return { reclaimed: false, record: v };
    const w = await this.a.compareAndSet(this.#ik(owner, key), r.version, { taskId: newTaskId, status: 'running', leaseUntil: now + leaseMs, attempts: (v.attempts || 1) + 1, previousTaskId: v.taskId });
    return w.ok ? { reclaimed: true, previousTaskId: v.taskId, previousStatus: v.status } : { reclaimed: false };
  }
  async renewLease(owner, key, { now = Date.now(), leaseMs = LEASE_MS } = {}) {
    const r = await this.a.get(this.#ik(owner, key)); if (!r || r.value.status !== 'running') return false;
    return (await this.a.compareAndSet(this.#ik(owner, key), r.version, { ...r.value, leaseUntil: now + leaseMs })).ok;
  }

  // ---- session revocation (deny-list) ----
  // A revoked session id is recorded here. Whether OTHER server instances see it depends on the adapter: see info.sessionRevocation
  // ('process-local' for MemoryAdapter = NOT reliable on Vercel; 'same-host' for FileAdapter; 'global' only for a real shared store).
  async revokeSession(sid, expSeconds) {
    if (typeof sid !== 'string' || !/^[a-f0-9]{24}$/.test(sid)) return { revoked: false };
    const r = await this.a.putIfAbsent(`revoked:${sid}`, { at: Date.now(), exp: Number(expSeconds) || 0 });
    return { revoked: true, newlyRevoked: r.ok, effective: this.info.sessionRevocation };
  }
  async isSessionRevoked(sid) { return Boolean(await this.a.get(`revoked:${sid}`)); }

  // ---- single-use approval nonces ----
  /** Atomic consume: exactly one caller ever gets { consumed:true } for a nonce (shared-store adapters only for cross-instance). */
  async consumeNonce(nonce, meta = {}, { now = Date.now() } = {}) {
    if (typeof nonce !== 'string' || !/^[a-f0-9]{16,64}$/.test(nonce)) return { consumed: false, reason: 'invalid_nonce' };
    const r = await this.a.putIfAbsent(`nonce:${nonce}`, { at: now, taskId: String(meta.taskId || ''), toolId: String(meta.toolId || ''), outcome: String(meta.outcome || 'consumed') });
    return r.ok ? { consumed: true } : { consumed: false, reason: 'already_consumed' };
  }
}

let singleton = null;
export function createTaskStoreFromEnv(env = process.env) {
  // Phase 4.2d: every configured shared/durable backend is wrapped by the storage guard so quota exhaustion halts storage-dependent work in ALL execution paths. MemoryAdapter is never a fallback.
  if (env.TASK_STORE === 'file' && env.TASK_STORE_DIR) return new TaskStore(guardAdapter(new FileAdapter(env.TASK_STORE_DIR)));
  if (env.TASK_STORE === 'upstash') return new TaskStore(guardAdapter(upstashFromEnv(env))); // opt-in; throws not_configured if URL/token are missing (never silently falls back)
  if (env.TASK_STORE === 'turso') return new TaskStore(guardAdapter(tursoFromEnv(env))); // PRIMARY shared store (owner decision 2026-12-09). Throws not_configured if URL/token are missing; never silently falls back to memory.
  return new TaskStore(new MemoryAdapter());
}
export function getTaskStore() { return (singleton ??= createTaskStoreFromEnv()); }
export function setTaskStoreForTests(s) { singleton = s; }
