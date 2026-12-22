// Durable, cross-instance KV adapter over Turso (libSQL) using the documented SQL-over-HTTP "Hrana" endpoint: POST <db-url>/v2/pipeline, Bearer auth.
// No SDK dependency. Same contract as Memory/File/Upstash adapters: get / putIfAbsent / compareAndSet / list(prefix).
// Atomicity is done by SINGLE SQL STATEMENTS (never read-then-write):
//   putIfAbsent    = INSERT ... ON CONFLICT(key) DO NOTHING          (affected_row_count 1 = created)
//   compareAndSet  = UPDATE ... SET version=version+1 WHERE key=? AND version=?  (affected_row_count 1 = won)
// Opt-in ONLY (TASK_STORE=turso + TURSO_DATABASE_URL + TURSO_AUTH_TOKEN). Nothing is provisioned here; the token is never logged or returned.
// Free-plan note (https://turso.tech/pricing, retrieved 2026-12-09): "Once you exceed the limit on any single metric (storage, rows read, rows written, or syncs), your databases are blocked" and overages are not available on Free.
// Classification (Phase 4.2c): the exact HTTP status / body of a BLOCKED database on the data-plane /v2/pipeline endpoint is NOT documented (the platform API response-code page lists only 200/401/402/403/409; no 429).
// So HTTP 429 alone is NEVER treated as quota exhaustion: plain 429 = storage_rate_limited (bounded read retry, no mission pause). Quota exhaustion is concluded ONLY when the response/statement error text contains the documented word "blocked" or "quota"
// (a wording heuristic; to be confirmed by a live, owner-run test). The app pauses missions only for storage_quota_exhausted and never retry-loops it.
export const TURSO_FAILURE_CLASSES = ['storage_auth_failed', 'storage_rate_limited', 'storage_quota_exhausted', 'storage_timeout', 'storage_unavailable', 'storage_bad_response', 'storage_corrupt_record'];
export const SCHEMA_VERSION = 1;
const fail = (code, message) => Object.assign(new Error(message), { code, status: 503 });
const T = v => ({ type: 'text', value: String(v) }); const I = v => ({ type: 'integer', value: String(v) });
const upperBound = p => (p ? p.slice(0, -1) + String.fromCharCode(p.charCodeAt(p.length - 1) + 1) : null);
const QUOTA_WORDING = /\bblocked\b|\bquota\b/i; const AUTH_WORDING = /\bauth|\btoken\b|unauthor/i;
export const classifyHttp = (status, bodyText = '') => { // pure; exported for tests
  if (status === 401 || status === 403) return 'storage_auth_failed';
  if (QUOTA_WORDING.test(bodyText) && (status === 402 || status === 429 || (status >= 400 && status < 500))) return 'storage_quota_exhausted';
  if (status === 429) return 'storage_rate_limited';
  return 'storage_unavailable';
};
const bodyMsg = d => { if (!d || typeof d !== 'object') return ''; const e = d.error; return typeof e === 'string' ? e : e && typeof e === 'object' ? `${e.code || ''} ${e.message || ''}` : typeof d.message === 'string' ? d.message : ''; };
const cell = c => (c == null || c.type === 'null' ? null : c.value);
export class TursoAdapter {
  kind = 'turso-libsql'; durable = true; sharedAcrossInstances = true;
  #health = { checkedAt: null, lastSuccessAt: null, lastFailureAt: null, failureClass: null }; #ready = false;
  constructor({ url, token, fetchImpl = globalThis.fetch, timeoutMs = 8000, prefix = 'allrounder:', maxListLimit = 5000, now = () => Date.now(), readRetries = 2, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    this.readRetries = readRetries; this.sleep = sleep;
    let u = null; try { u = new URL(String(url || '').replace(/^libsql:\/\//, 'https://')); } catch { /* invalid */ }
    if (!u || u.protocol !== 'https:' || u.username || u.password || !token) throw Object.assign(new Error('Turso database URL (https/libsql, no embedded credentials) and auth token are required.'), { code: 'not_configured' });
    this.endpoint = `${u.origin}${u.pathname.replace(/\/+$/, '')}/v2/pipeline`; this.token = String(token); this.f = fetchImpl; this.timeoutMs = timeoutMs; this.p = prefix; this.maxListLimit = maxListLimit; this.now = now;
  }
  #redact(s) { let o = String(s ?? ''); if (this.token) o = o.split(this.token).join('[redacted]'); return o.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 120); }
  #ok() { const t = this.now(); this.#health = { ...this.#health, checkedAt: t, lastSuccessAt: t, failureClass: null }; }
  #bad(e) { const t = this.now(); this.#health = { ...this.#health, checkedAt: t, lastFailureAt: t, failureClass: e.code }; return e; }
  /** Run statements on ONE connection (single pipeline). Returns the array of execute results. */
  async #run(stmts) {
    const ctl = new AbortController(); let timedOut = false; const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, this.timeoutMs);
    try {
      let r; try { r = await this.f(this.endpoint, { method: 'POST', headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ requests: [...stmts.map(([sql, args = []]) => ({ type: 'execute', stmt: { sql, args } })), { type: 'close' }] }), signal: ctl.signal }); }
      catch { throw fail(timedOut ? 'storage_timeout' : 'storage_unavailable', timedOut ? 'Storage request timed out.' : 'Storage unreachable.'); }
      let d; try { d = await r.json(); } catch { d = undefined; }
      if (!r.ok) {
        const cls = classifyHttp(r.status, bodyMsg(d)); const ra = Number(r.headers?.get?.('retry-after')); const e = fail(cls, cls === 'storage_auth_failed' ? `Storage rejected the credentials (${r.status}).` : cls === 'storage_quota_exhausted' ? `Storage reports its quota is exhausted or the database is blocked (${r.status}).` : cls === 'storage_rate_limited' ? `Storage rate limit reached (${r.status}); this is NOT a quota exhaustion.` : `Storage request failed (${r.status}${bodyMsg(d) ? `: ${this.#redact(bodyMsg(d))}` : ''})`);
        if (Number.isFinite(ra) && ra >= 0) e.retryAfterMs = Math.min(ra * 1000, 30000); throw e;
      }
      if (!d || typeof d !== 'object' || !Array.isArray(d.results) || d.results.length < stmts.length) throw fail('storage_bad_response', 'Storage returned a malformed response.');
      const out = [];
      for (let i = 0; i < stmts.length; i++) {
        const x = d.results[i];
        if (x?.type === 'error') { const m = `${x.error?.code || ''} ${x.error?.message || ''}`; throw fail(QUOTA_WORDING.test(m) ? 'storage_quota_exhausted' : AUTH_WORDING.test(m) ? 'storage_auth_failed' : 'storage_unavailable', `Storage statement failed: ${this.#redact(m)}`); }
        const res = x?.response?.result; if (x?.type !== 'ok' || !res || !Array.isArray(res.rows) && res.rows !== undefined) throw fail('storage_bad_response', 'Malformed statement result.'); out.push({ rows: res.rows || [], affected: Number(res.affected_row_count ?? 0) });
      }
      this.#ok(); return out;
    } catch (e) { throw this.#bad(e.code && String(e.code).startsWith('storage_') ? e : fail('storage_unavailable', 'Storage unreachable.')); } finally { clearTimeout(timer); }
  }
  /** Idempotent schema migration (v1). Safe to call repeatedly; called lazily before first use. */
  async migrate() {
    await this.#run([
      ['CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)'],
      ['CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, version INTEGER NOT NULL CHECK (version >= 1), updated_at INTEGER NOT NULL)'],
      ['INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?) ON CONFLICT(version) DO NOTHING', [I(SCHEMA_VERSION), I(this.now())]]]);
    this.#ready = true; return { schemaVersion: SCHEMA_VERSION };
  }
  /** Destructive: drops the kv table. Requires explicit confirm === 'DROP kv'. Export metadata first. */
  async rollbackMigration({ confirm } = {}) {
    if (confirm !== 'DROP kv') throw Object.assign(new Error('Rollback drops all stored metadata; pass confirm: "DROP kv" after exporting.'), { code: 'confirmation_required' });
    await this.#run([['DROP TABLE IF EXISTS kv'], ['DELETE FROM schema_migrations WHERE version = ?', [I(SCHEMA_VERSION)]]]); this.#ready = false; return { rolledBack: SCHEMA_VERSION };
  }
  /** Bounded retry for IDEMPOTENT READS only: rate limit / timeout / unavailable. Never for quota, auth, malformed or corrupt, and never for writes (their outcome may be unknown). */
  async #readRun(stmts) {
    for (let i = 0; ; i++) {
      try { return await this.#run(stmts); }
      catch (e) { if (i >= this.readRetries || !['storage_rate_limited', 'storage_timeout', 'storage_unavailable'].includes(e.code)) throw e; await this.sleep(e.retryAfterMs ?? Math.min(200 * 2 ** i, 2000)); }
    }
  }
  async #ensure() { if (!this.#ready) await this.migrate(); }
  #k(key) { return this.p + key; }
  #parse(valueText, versionCell, key) {
    let value; try { value = JSON.parse(valueText); } catch { value = undefined; } const version = Number(versionCell);
    if (typeof valueText !== 'string' || value === undefined || !Number.isInteger(version) || version < 1) throw this.#bad(fail('storage_corrupt_record', `Stored record is invalid: ${this.#redact(key)}`));
    return { value, version };
  }
  async get(key) { await this.#ensure(); const [r] = await this.#readRun([['SELECT value, version FROM kv WHERE key = ?', [T(this.#k(key))]]]); if (!r.rows.length) return null; return this.#parse(cell(r.rows[0][0]), cell(r.rows[0][1]), key); }
  async putIfAbsent(key, value) { await this.#ensure(); const [r] = await this.#run([['INSERT INTO kv (key, value, version, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(key) DO NOTHING', [T(this.#k(key)), T(JSON.stringify(value)), I(this.now())]]]); return r.affected === 1 ? { ok: true, version: 1 } : { ok: false }; }
  async compareAndSet(key, expectedVersion, value) {
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) return { ok: false }; await this.#ensure();
    const [r] = await this.#run([['UPDATE kv SET value = ?, version = version + 1, updated_at = ? WHERE key = ? AND version = ?', [T(JSON.stringify(value)), I(this.now()), T(this.#k(key)), I(expectedVersion)]]]);
    return r.affected === 1 ? { ok: true, version: expectedVersion + 1 } : { ok: false };
  }
  /** Version-checked delete (single conditional DELETE). Used only by explicit, approved rollback/cleanup flows. */
  async deleteIfVersion(key, expectedVersion) { if (!Number.isInteger(expectedVersion) || expectedVersion < 1) return { ok: false }; await this.#ensure(); const [r] = await this.#run([['DELETE FROM kv WHERE key = ? AND version = ?', [T(this.#k(key)), I(expectedVersion)]]]); return { ok: r.affected === 1 }; }
  /** Deterministic key order. `after` (a key previously returned) continues a listing; use for pagination beyond `limit`. */
  async list(prefix, limit = 200, { after = null } = {}) {
    await this.#ensure(); const cap = Math.max(1, Math.min(Number(limit) || 200, this.maxListLimit)); const lo = this.#k(prefix); const hi = upperBound(lo);
    const where = []; const args = []; where.push('key >= ?'); args.push(T(lo)); if (hi) { where.push('key < ?'); args.push(T(hi)); } if (after != null) { where.push('key > ?'); args.push(T(this.#k(after))); }
    const [r] = await this.#readRun([[`SELECT key, value, version FROM kv WHERE ${where.join(' AND ')} ORDER BY key LIMIT ?`, [...args, I(cap)]]]);
    return r.rows.map(row => { const k = cell(row[0]); if (typeof k !== 'string' || !k.startsWith(this.p)) throw this.#bad(fail('storage_bad_response', 'Unexpected key in listing.')); const key = k.slice(this.p.length); return { key, ...this.#parse(cell(row[1]), cell(row[2]), key) }; });
  }
  /** Independent COUNT(*) for a prefix (one statement). Export compares it with the number of records it paged through. */
  async count(prefix) { await this.#ensure(); const lo = this.#k(prefix); const hi = upperBound(lo); const [r] = await this.#readRun([[`SELECT COUNT(*) FROM kv WHERE key >= ?${hi ? ' AND key < ?' : ''}`, hi ? [T(lo), T(hi)] : [T(lo)]]]); const n = Number(cell(r.rows[0]?.[0])); if (!Number.isInteger(n) || n < 0) throw this.#bad(fail('storage_bad_response', 'Malformed count.')); return n; }
  async health() {
    const t0 = Date.now();
    try { const [r] = await this.#run([['SELECT 1']]); if (cell(r.rows[0]?.[0]) !== '1') throw this.#bad(fail('storage_bad_response', 'Unexpected health reply.')); return { reachable: true, latencyMs: Date.now() - t0, checkedAt: this.#health.checkedAt, lastSuccessAt: this.#health.lastSuccessAt, failureClass: null }; }
    catch (e) { return { reachable: false, latencyMs: Date.now() - t0, checkedAt: this.#health.checkedAt, lastSuccessAt: this.#health.lastSuccessAt, failureClass: e.code || 'storage_unavailable' }; }
  }
  get lastHealth() { return { ...this.#health }; }
}
export const tursoFromEnv = (env = process.env) => new TursoAdapter({ url: env.TURSO_DATABASE_URL, token: env.TURSO_AUTH_TOKEN });
