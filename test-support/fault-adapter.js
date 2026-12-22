// Phase 4.2f test support — a fault-injecting KV adapter that wraps MemoryAdapter. MOCKED: this is NOT live Turso.
// Tests wrap it with the PRODUCTION guardAdapter() so the real StorageGuard/engine-guard/route code runs unchanged.
//   block(code, ops, keyRegex, { applyThenFail, skip, times })
//     applyThenFail: the write IS applied, then the error is thrown (models a lost response after a successful commit)
//     skip:          let the first N matching calls through before the fault starts (e.g. skip the "pending" CAS, fail the "finalise" CAS)
//     times:         stop faulting after N faults (default: unlimited)
import { MemoryAdapter } from '../api/_lib/task-store.js';

export const coded = (code, message = code) => Object.assign(new Error(message), { code, status: 503 });
export const ALL_OPS = ['get', 'list', 'putIfAbsent', 'compareAndSet', 'deleteIfVersion'];

export class FaultAdapter {
  kind = 'turso-libsql'; durable = true; sharedAcrossInstances = true; fault = null; innerCalls = 0; applied = []; log = [];
  constructor(base = new MemoryAdapter()) { this.base = base; }
  block(code, ops = ALL_OPS, key = null, { applyThenFail = false, skip = 0, times = Infinity } = {}) { this.fault = { code, ops: new Set(ops), key, applyThenFail, skip, times, hits: 0, fired: 0 }; }
  clear() { this.fault = null; }
  #hit(op, key) {
    const f = this.fault; if (!f || !f.ops.has(op) || (f.key && !f.key.test(key ?? ''))) return null;
    if (f.hits++ < f.skip) return null; if (f.fired >= f.times) return null; f.fired++; return f;
  }
  async #do(op, key, run) {
    this.innerCalls++; const f = this.#hit(op, key); this.log.push({ op, key: String(key ?? ''), fault: f ? f.code : null });
    if (f && !f.applyThenFail) throw coded(f.code);
    const r = await run(); if (f && f.applyThenFail) { this.applied.push(key); throw coded(f.code); } return r;
  }
  get(k) { return this.#do('get', k, () => this.base.get(k)); }
  list(p, l, o) { return this.#do('list', p, () => this.base.list(p, l, o)); }
  putIfAbsent(k, v) { return this.#do('putIfAbsent', k, () => this.base.putIfAbsent(k, v)); }
  compareAndSet(k, e, v) { return this.#do('compareAndSet', k, () => this.base.compareAndSet(k, e, v)); }
  deleteIfVersion(k, e) { return this.#do('deleteIfVersion', k, () => this.base.deleteIfVersion(k, e)); }
  get lastHealth() { return { failureClass: this.fault?.code || null }; }
  async health() { const f = this.fault; return f && f.ops.has('get') && !f.key ? { reachable: false, latencyMs: 1, failureClass: f.code } : { reachable: true, latencyMs: 1, failureClass: null }; }
}
