// MOCKED object-storage provider for the ArtifactStore contract suite. NOT a real service: it only models the documented provider CONTRACT
// (see api/_lib/artifact-backends.js) plus injectable faults. Declares globallyDurable:false and verifiedLive:false so it can never be mistaken for durable storage.
const coded = (code, message = code) => Object.assign(new Error(message), { code });
export class MockObjectProvider {
  kind = 'mock-object-store'; globallyDurable = false; verifiedLive = false;
  constructor({ maxObjectBytes = Infinity, quotaBytes = Infinity, listPageSize = Infinity } = {}) { this.listPageSize = listPageSize; this.maxObjectBytes = maxObjectBytes; this.quotaBytes = quotaBytes; this.objs = new Map(); this.faults = []; this.calls = { put: 0, get: 0, head: 0, delete: 0, list: 0 }; }
  /** inject(op, code, { times, applyThenFail, partial, hang, match }) — applyThenFail = the write IS applied but the response is lost; partial = only half the bytes are stored before failing. */
  inject(op, code, o = {}) { this.faults.push({ op, code, times: 1, ...o }); }
  #fault(op, key) { const f = this.faults.find(x => x.op === op && x.times > 0 && (!x.match || x.match.test(key))); if (f) f.times--; return f; }
  used() { let n = 0; for (const b of this.objs.values()) n += b.length; return n; }
  keys() { return [...this.objs.keys()]; } has(k) { return this.objs.has(k); }
  tamper(key, fn) { this.objs.set(key, fn(Buffer.from(this.objs.get(key)))); }
  async put(key, buf) {
    this.calls.put++; const f = this.#fault('put', key);
    if (f?.hang) return new Promise(() => {});
    if (f?.partial) { this.objs.set(key, Buffer.from(buf.subarray(0, Math.floor(buf.length / 2)))); throw coded(f.code); }
    if (f && !f.applyThenFail && !f.shortStore) throw coded(f.code);
    if (buf.length > this.maxObjectBytes) throw coded('object_too_large');
    if (this.used() - (this.objs.get(key)?.length || 0) + buf.length > this.quotaBytes) throw coded('object_quota_exhausted');
    this.objs.set(key, f?.shortStore ? Buffer.from(buf.subarray(0, buf.length - 1)) : Buffer.from(buf));
    if (f?.applyThenFail) throw coded(f.code); return { size: this.objs.get(key).length };
  }
  async get(key) { this.calls.get++; const f = this.#fault('get', key); if (f) throw coded(f.code); const b = this.objs.get(key); return b ? Buffer.from(b) : null; }
  async head(key) { this.calls.head++; const f = this.#fault('head', key); if (f) throw coded(f.code); const b = this.objs.get(key); return b ? { size: b.length } : null; }
  async delete(key) { this.calls.delete++; const f = this.#fault('delete', key); if (f) throw coded(f.code); this.objs.delete(key); return true; }
  /** listPageSize = Infinity -> LEGACY complete array. Finite -> PAGED { items, cursor } ordered by key; cursor = last key returned (next page = keys strictly greater). */
  async list(prefix, o = {}) { this.calls.list++; const f = this.#fault('list', prefix); if (f) throw coded(f.code); const all = [...this.objs].filter(([k]) => k.startsWith(prefix)).map(([key, b]) => ({ key, size: b.length })).sort((x, y) => (x.key < y.key ? -1 : 1));
    if (this.listPageSize === Infinity) return all; const rest = o.cursor == null ? all : all.filter(x => x.key > o.cursor); const items = rest.slice(0, this.listPageSize); return { items, cursor: rest.length > items.length ? items[items.length - 1].key : null }; }
}
