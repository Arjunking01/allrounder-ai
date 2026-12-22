// MOCKED Turso/libSQL data plane for tests and browser QA (Phase 4.2g).
// Speaks the subset of the Hrana-over-HTTP protocol that api/_lib/turso-adapter.js uses (POST <db>/v2/pipeline, Bearer auth,
// `execute` + `close` requests) and executes the adapter's REAL SQL on a REAL SQLite engine (node:sqlite).
// It verifies SQL syntax, atomic single-statement semantics and affected_row_count handling. It is NOT Turso: it cannot prove
// network behaviour, plan limits, the exact blocked-database response, or libSQL-specific features. Never call this "live".
import { DatabaseSync } from 'node:sqlite';

const enc = v => (v === null || v === undefined ? { type: 'null' } : typeof v === 'bigint' || Number.isInteger(v) ? { type: 'integer', value: String(v) } : typeof v === 'number' ? { type: 'float', value: v } : { type: 'text', value: String(v) });
const dec = a => (a.type === 'null' ? null : a.type === 'integer' ? BigInt(a.value) : a.type === 'float' ? Number(a.value) : String(a.value));
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/**
 * createHranaEmulator({ token, path }) -> { fetch, db, setFault, log, stats }
 * Faults (applied to the NEXT n matching requests, or until cleared when times = Infinity):
 *   { kind: 'unavailable' }                 network failure (fetch rejects)
 *   { kind: 'http', status, body, headers } fixed HTTP response (e.g. 401, 429 plain, 429 with "blocked", 503)
 *   { kind: 'hang' }                        never answers until aborted (adapter timeout path)
 *   { kind: 'malformed' }                   200 with a non-Hrana body
 *   { kind: 'stmt_error', message, code }   200 with a per-statement error
 *   { kind: 'corrupt_rows' }                real execution, but SELECT value/version cells are garbled
 *   any fault may carry `match: RegExp|string` and applies only to requests whose statements match it (e.g. /SELECT 1/ = health probe only)
 *   { kind: 'drop_response' }               statements EXECUTE and commit, then the response is lost (network error): uncertain write
 */
export function createHranaEmulator({ token = 'emu-token', path = '/v2/pipeline', filename = ':memory:' } = {}) {
  const state = { token }; const db = new DatabaseSync(filename); const faults = []; const log = []; const stats = { requests: 0, statements: 0, rejectedAuth: 0 };
  const setFault = (f, times = 1) => { faults.push({ ...f, left: times }); };
  const clearFaults = () => { faults.length = 0; };
  const nextFault = sqls => { const i = faults.findIndex(x => !x.match || sqls.some(q => (x.match instanceof RegExp ? x.match.test(q) : q.includes(x.match)))); if (i < 0) return null; const f = faults[i]; if (f.left !== Infinity && --f.left <= 0) faults.splice(i, 1); return f; };
  async function emuFetch(url, init = {}) {
    const u = new URL(String(url)); stats.requests++;
    if (u.pathname !== path || init.method !== 'POST') return json(404, { error: 'not found' });
    const auth = (init.headers?.authorization || init.headers?.Authorization || '');
    if (auth !== `Bearer ${state.token}`) { stats.rejectedAuth++; return json(401, { error: 'Unauthorized: invalid auth token' }); }
    let reqBody; try { reqBody = JSON.parse(init.body); } catch { reqBody = { requests: [] }; } const f = nextFault((reqBody.requests || []).filter(r => r.type === 'execute').map(r => r.stmt.sql));
    if (f?.kind === 'unavailable') throw new TypeError('fetch failed (emulated network failure)');
    if (f?.kind === 'hang') await new Promise((_, no) => { init.signal?.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' }))); });
    if (f?.kind === 'http') return json(f.status, f.body ?? {}, f.headers);
    if (f?.kind === 'malformed') return json(200, { nope: true });
    const body = reqBody; const results = [];
    for (const r of body.requests) {
      if (r.type === 'close') { results.push({ type: 'ok', response: { type: 'close' } }); continue; }
      if (r.type !== 'execute') { results.push({ type: 'error', error: { message: `unsupported request ${r.type}` } }); continue; }
      stats.statements++; log.push({ sql: r.stmt.sql.replace(/\s+/g, ' ').slice(0, 140), at: Date.now() });
      if (f?.kind === 'stmt_error') { results.push({ type: 'error', error: { message: f.message || 'statement failed', code: f.code || 'SQLITE_ERROR' } }); break; }
      try {
        const st = db.prepare(r.stmt.sql); const args = (r.stmt.args || []).map(dec); const isRead = /^\s*(select|pragma|with)\b/i.test(r.stmt.sql);
        if (isRead) {
          st.setReadBigInts(true); const rows = st.all(...args); const cols = st.columns().map(c => ({ name: c.name }));
          const out = rows.map(row => cols.map(c => enc(row[c.name])));
          if (f?.kind === 'corrupt_rows') for (const row of out) { if (row.length >= 2) row[1] = { type: 'text', value: '{not json' }; }
          results.push({ type: 'ok', response: { type: 'execute', result: { cols, rows: out, affected_row_count: 0, last_insert_rowid: null } } });
        } else { const info = st.run(...args); results.push({ type: 'ok', response: { type: 'execute', result: { cols: [], rows: [], affected_row_count: Number(info.changes), last_insert_rowid: null } } }); }
      } catch (e) { results.push({ type: 'error', error: { message: String(e.message), code: e.code || 'SQLITE_ERROR' } }); break; }
    }
    if (f?.kind === 'drop_response') throw new TypeError('fetch failed (emulated: response lost after commit)');
    return json(200, { baton: null, base_url: null, results });
  }
  return { fetch: emuFetch, db, setFault, clearFaults, log, stats, setToken: t => { state.token = t; }, get token() { return state.token; } };
}
