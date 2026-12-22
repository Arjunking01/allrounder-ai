// Durable, cross-instance KV adapter over the Upstash Redis REST API (also what Vercel Marketplace "Upstash Redis" injects as KV_REST_API_URL/TOKEN).
// Same contract as MemoryAdapter/FileAdapter: get / putIfAbsent / compareAndSet (version-checked, atomic via a Lua script) / list(prefix).
// Opt-in ONLY: TASK_STORE=upstash plus URL+token in the server environment. NOTHING is provisioned by this code and the token is never logged or returned.
// Mission metadata and small records only: archives/blobs stay in the artifact store (see docs/STORAGE-AND-SANDBOX-OPTIONS-4.1.md).
// Phase 4.2 hardening: failure classes, token redaction everywhere, record validation, SCAN pagination/dedupe/bounds, honest health().
// A failed operation ALWAYS throws a coded error (storage_*). Nothing here ever falls back to process memory.
const CAS = "local c=redis.call('GET',KEYS[1]) if not c then return 0 end local ok,o=pcall(cjson.decode,c) if not ok or type(o)~='table' then return 0 end if o.v ~= tonumber(ARGV[1]) then return 0 end redis.call('SET',KEYS[1],ARGV[2]) return 1";
const DEL = "local c=redis.call('GET',KEYS[1]) if not c then return 0 end local ok,o=pcall(cjson.decode,c) if not ok or type(o)~='table' then return 0 end if o.v ~= tonumber(ARGV[1]) then return 0 end redis.call('DEL',KEYS[1]) return 1";
const esc = s => s.replace(/[\\*?\[\]]/g, m => `\\${m}`);
const MAX_SCAN_PAGES = 500;
export const STORAGE_FAILURE_CLASSES = ['storage_auth_failed', 'storage_rate_limited', 'storage_timeout', 'storage_unavailable', 'storage_bad_response', 'storage_corrupt_record'];
const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, status: 503, ...extra });
export class UpstashAdapter {
  kind = 'upstash-redis'; durable = true; sharedAcrossInstances = true;
  #health = { checkedAt: null, lastSuccessAt: null, lastFailureAt: null, failureClass: null };
  constructor({ url, token, fetchImpl = globalThis.fetch, timeoutMs = 8000, prefix = 'allrounder:', maxScanLimit = 5000 } = {}) {
    let u = null; try { u = new URL(url || ''); } catch { /* invalid */ }
    if (!u || u.protocol !== 'https:' || u.username || u.password || !token) throw Object.assign(new Error('Upstash REST URL (https, no embedded credentials) and token are required.'), { code: 'not_configured' });
    this.url = u.origin + u.pathname.replace(/\/+$/, ''); this.token = String(token); this.f = fetchImpl; this.timeoutMs = timeoutMs; this.p = prefix; this.maxScanLimit = maxScanLimit;
  }
  #redact(s) { let out = String(s ?? ''); if (this.token) out = out.split(this.token).join('[redacted]'); return out.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]'); }
  #ok() { const t = Date.now(); this.#health = { ...this.#health, checkedAt: t, lastSuccessAt: t, failureClass: null }; }
  #bad(err) { const t = Date.now(); this.#health = { ...this.#health, checkedAt: t, lastFailureAt: t, failureClass: err.code }; return err; }
  async #cmd(...args) {
    const ctl = new AbortController(); let timedOut = false; const t = setTimeout(() => { timedOut = true; ctl.abort(); }, this.timeoutMs);
    try {
      let r; try { r = await this.f(this.url, { method: 'POST', headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' }, body: JSON.stringify(args), signal: ctl.signal }); }
      catch { throw fail(timedOut ? 'storage_timeout' : 'storage_unavailable', timedOut ? 'Storage request timed out.' : 'Storage unreachable.'); }
      let d; try { d = await r.json(); } catch { d = undefined; }
      if (r.status === 401 || r.status === 403) throw fail('storage_auth_failed', `Storage rejected the credentials (${r.status}).`);
      if (r.status === 429) throw fail('storage_rate_limited', 'Storage rate limit reached (429).');
      if (!r.ok) throw fail('storage_unavailable', `Storage request failed (${r.status}${d && typeof d === 'object' && d.error ? `: ${this.#redact(d.error).slice(0, 80)}` : ''})`);
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw fail('storage_bad_response', 'Storage returned a malformed response.');
      if (d.error) throw fail('storage_unavailable', `Storage command failed: ${this.#redact(d.error).slice(0, 80)}`);
      if (!('result' in d)) throw fail('storage_bad_response', 'Storage response had no result.');
      this.#ok(); return d.result;
    } catch (e) { throw this.#bad(e.code && String(e.code).startsWith('storage_') ? e : fail('storage_unavailable', 'Storage unreachable.')); } finally { clearTimeout(t); }
  }
  #k(key) { return this.p + key; }
  #parse(raw, key) {
    let o; try { o = typeof raw === 'string' ? JSON.parse(raw) : null; } catch { o = null; }
    if (!o || typeof o !== 'object' || !Number.isInteger(o.v) || o.v < 1 || !('value' in o)) throw this.#bad(fail('storage_corrupt_record', `Stored record is invalid: ${this.#redact(key).slice(0, 80)}`));
    return { value: o.value, version: o.v };
  }
  async get(key) { const r = await this.#cmd('GET', this.#k(key)); if (r == null) return null; return this.#parse(r, key); }
  async putIfAbsent(key, value) { const ok = await this.#cmd('SET', this.#k(key), JSON.stringify({ v: 1, value }), 'NX'); return ok === 'OK' ? { ok: true, version: 1 } : { ok: false }; }
  async compareAndSet(key, expectedVersion, value) {
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) return { ok: false };
    const r = await this.#cmd('EVAL', CAS, '1', this.#k(key), String(expectedVersion), JSON.stringify({ v: expectedVersion + 1, value }));
    return Number(r) === 1 ? { ok: true, version: expectedVersion + 1 } : { ok: false };
  }
  async deleteIfVersion(key, expectedVersion) { if (!Number.isInteger(expectedVersion) || expectedVersion < 1) return { ok: false }; return { ok: Number(await this.#cmd('EVAL', DEL, '1', this.#k(key), String(expectedVersion))) === 1 }; }
  get maxListLimit() { return this.maxScanLimit; }
  async list(prefix, limit = 200, { after = null } = {}) {
    const ordered = after != null; // ordered/complete mode: SCAN order is arbitrary, so the WHOLE prefix must be scanned before sorting and slicing (otherwise a page could skip keys)
    const cap = Math.max(1, Math.min(Number(limit) || 200, this.maxScanLimit)); const seen = new Set(); let cursor = '0'; let pages = 0;
    do {
      const res = await this.#cmd('SCAN', cursor, 'MATCH', `${esc(this.#k(prefix))}*`, 'COUNT', '200');
      if (!Array.isArray(res) || res.length !== 2 || !Array.isArray(res[1])) throw this.#bad(fail('storage_bad_response', 'Malformed SCAN response.'));
      cursor = String(res[0]); for (const k of res[1]) if (typeof k === 'string' && k.startsWith(this.#k(prefix))) seen.add(k);
      if (++pages > MAX_SCAN_PAGES) throw this.#bad(fail('storage_bad_response', 'SCAN did not terminate.'));
    } while (cursor !== '0' && (ordered || seen.size < cap));
    if (ordered) for (const k of [...seen]) if (k.slice(this.p.length) <= after) seen.delete(k);
    const picked = [...seen].sort().slice(0, cap); if (!picked.length) return [];
    const vals = await this.#cmd('MGET', ...picked);
    if (!Array.isArray(vals) || vals.length !== picked.length) throw this.#bad(fail('storage_bad_response', 'Malformed MGET response.'));
    return picked.flatMap((k, i) => vals[i] == null ? [] : [{ key: k.slice(this.p.length), ...this.#parse(vals[i], k.slice(this.p.length)) }]); // deleted/expired between SCAN and MGET: skipped
  }
  /** Live reachability check (PING + authenticated round trip). Never claims health from configuration alone. */
  async health() {
    const t0 = Date.now();
    try { const r = await this.#cmd('PING'); const ok = r === 'PONG'; if (!ok) throw this.#bad(fail('storage_bad_response', 'Unexpected PING reply.')); return { reachable: true, latencyMs: Date.now() - t0, checkedAt: this.#health.checkedAt, lastSuccessAt: this.#health.lastSuccessAt, failureClass: null }; }
    catch (e) { return { reachable: false, latencyMs: Date.now() - t0, checkedAt: this.#health.checkedAt, lastSuccessAt: this.#health.lastSuccessAt, failureClass: e.code || 'storage_unavailable' }; }
  }
  get lastHealth() { return { ...this.#health }; }
}
export const upstashFromEnv = (env = process.env) => new UpstashAdapter({ url: env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL, token: env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN });
