// Phase 4.2d — storage-failure guard for the REAL execution paths (task claim, lease renewal, checkpoint/commit, notifications, mission runtime).
// It wraps the storage adapter itself, so EVERY caller is covered, not only the /api/missions route.
//
// Truth rules (read these before changing anything):
//  * A "halt" is a LOCAL, process-scoped decision: "this server process saw a confirmed storage_quota_exhausted and will not start more storage-dependent work".
//    It is NOT a durable mission state. Durability is claimed only by quota-pause.js after a CAS write actually succeeds.
//  * While halted, every adapter call fails fast with the same classified error (code storage_quota_exhausted, locallyHalted:true). Nothing is retried in a loop.
//    At most ONE health probe per cooldown window is allowed through; if it answers, the halt is cleared (recovery). Nothing else bypasses the halt except explicit control-plane work (runControl).
//  * Only the confirmed quota class halts. Ordinary 429 rate limits, timeouts, unavailability and auth failures keep their own policies and never halt or pause.
//  * A WRITE that fails with timeout / unavailable / malformed-response has an UNKNOWN outcome (it may have been applied). It is flagged outcomeUncertain and remembered so resume can reconcile; it is never replayed blindly.
//  * No silent MemoryAdapter fallback and no silent failover to another backend exists here: the wrapped adapter is the only backend.
import { AsyncLocalStorage } from 'node:async_hooks';

export const QUOTA = 'storage_quota_exhausted';
const WRITE_OPS = new Set(['putIfAbsent', 'compareAndSet', 'deleteIfVersion']);
const GUARDED_OPS = new Set(['get', 'list', 'count', ...WRITE_OPS]);
const UNCERTAIN_CLASSES = new Set(['storage_timeout', 'storage_unavailable', 'storage_bad_response']);
const als = new AsyncLocalStorage();

export class StorageGuard {
  #halt = null; #uncertain = []; #attempts = new Map();
  constructor({ now = () => Date.now(), probeCooldownMs = 30000 } = {}) { this.now = now; this.probeCooldownMs = probeCooldownMs; this.restoredCount = 0; }
  get halted() { return this.#halt !== null; }
  status() { return { halted: this.halted, failureClass: this.#halt?.failureClass || null, since: this.#halt?.since || null, trips: this.#halt?.trips || 0, lastProbeAt: this.#halt?.lastProbeAt || null, uncertainWrites: this.#uncertain.length, recoveredCount: this.restoredCount, scope: 'this-server-process', durable: false }; }
  trip(failureClass = QUOTA) { const t = this.now(); this.#halt = this.#halt ? { ...this.#halt, trips: this.#halt.trips + 1 } : { failureClass, since: t, lastProbeAt: t, trips: 1 }; }
  clear() { if (this.#halt) { this.#halt = null; this.restoredCount++; return true; } return false; }
  /** Control-plane work (pause persistence, health probe, resume reconciliation) may touch storage while halted. */
  runControl(fn) { return als.run({ control: true }, fn); }
  get inControl() { return als.getStore()?.control === true; }
  /** Bounded control attempts: true at most once per `ms` for a given key (prevents a retry storm of pause/lookup writes). */
  allowAttempt(key, ms = this.probeCooldownMs) { const t = this.now(); const last = this.#attempts.get(key); if (last != null && t - last < ms) return false; this.#attempts.set(key, t); if (this.#attempts.size > 500) this.#attempts.delete(this.#attempts.keys().next().value); return true; }
  /** Called before every guarded adapter call. Throws while halted; lets a single probe through per cooldown. */
  async admit(inner) {
    if (!this.#halt || this.inControl) return;
    const t = this.now();
    if (t - this.#halt.lastProbeAt >= this.probeCooldownMs) {
      this.#halt.lastProbeAt = t; // claimed BEFORE awaiting: concurrent callers see the new timestamp and fail fast
      const h = await this.runControl(async () => (typeof inner.health === 'function' ? inner.health() : { reachable: true })).catch(() => ({ reachable: false }));
      if (h.reachable) { this.clear(); return; }
    }
    throw Object.assign(new Error('Storage is halted in this server process after a confirmed free-plan quota exhaustion. No storage-dependent work was started.'), { code: QUOTA, status: 503, locallyHalted: true });
  }
  observe(op, key, e) {
    if (!e || e.locallyHalted) return;
    if (e.code === QUOTA) this.trip(QUOTA);
    if (WRITE_OPS.has(op) && UNCERTAIN_CLASSES.has(e.code)) { e.outcomeUncertain = true; this.#uncertain.push({ op, key: String(key ?? '').slice(0, 200), at: this.now(), failureClass: e.code }); if (this.#uncertain.length > 200) this.#uncertain.shift(); }
  }
  uncertainFor(predicate = () => true) { return this.#uncertain.filter(u => predicate(u.key)); }
  /** Forget uncertain-write records after the real stored state was re-read and reconciled. */
  settleUncertain(predicate) { const before = this.#uncertain.length; this.#uncertain = this.#uncertain.filter(u => !predicate(u.key)); return before - this.#uncertain.length; }
}

/** Wrap an adapter. The wrapper keeps kind/durable/sharedAcrossInstances (truthful reporting) and exposes `.guard` / `.raw`. */
export function guardAdapter(inner, guard = new StorageGuard()) {
  return new Proxy(inner, {
    get(target, prop) {
      if (prop === 'guard') return guard; if (prop === 'raw') return target;
      if (GUARDED_OPS.has(prop) && typeof target[prop] === 'function') return async (...args) => { await guard.admit(target); try { return await target[prop](...args); } catch (e) { guard.observe(prop, args[0], e); throw e; } };
      if (prop === 'health' && typeof target.health === 'function') return async (...a) => { const h = await target.health(...a); if (h && h.reachable === false && h.failureClass === QUOTA) guard.trip(QUOTA); else if (h && h.reachable === true && guard.halted) guard.clear(); return h; };
      const v = Reflect.get(target, prop, target); return typeof v === 'function' ? v.bind(target) : v;
    }
  });
}
export const guardOf = adapter => adapter?.guard || null;
