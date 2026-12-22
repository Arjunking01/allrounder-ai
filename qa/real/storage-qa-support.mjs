// Phase 4.2g — storage full-stack QA support. ACTIVE ONLY when QA_STORE=turso-emulated.
// The REAL TursoAdapter (guard-wrapped, as in production) talks to a MOCKED Hrana endpoint backed by real SQLite (test-support/hrana-sqlite-emulator.js).
// This is NOT live Turso. All credentials are fake; the endpoint host is the reserved ".example" domain and never leaves the process.
// QA-only control endpoints (loopback server only): /__st (faults), /__st_seed, /__st_state, /__st_drop, /__st_stats.
import { createHranaEmulator } from '../../test-support/hrana-sqlite-emulator.js';
export const STORAGE_QA = process.env.QA_STORE === 'turso-emulated';
export const QA_TURSO_HOST = 'qa-db.turso.example';
export const QA_TURSO_TOKEN = 'qa-fake-turso-token-0123456789abcdef-NEVER-REAL';
export const QA_TURSO_ENV = { TASK_STORE: 'turso', TURSO_DATABASE_URL: `https://${QA_TURSO_HOST}`, TURSO_AUTH_TOKEN: QA_TURSO_TOKEN };
const FAULTS = {
  unavailable: { kind: 'unavailable' }, auth: { kind: 'http', status: 401, body: { error: 'Unauthorized: invalid auth token' } },
  ratelimit: { kind: 'http', status: 429, body: { error: 'Too many requests' }, headers: { 'retry-after': '0' } },
  quota: { kind: 'http', status: 429, body: { error: 'database is blocked: monthly quota exceeded (QA-MOCKED wording)' } },
  server503: { kind: 'http', status: 503, body: { error: 'service unavailable' } }, malformed: { kind: 'malformed' }, corrupt: { kind: 'corrupt_rows' }, hang: { kind: 'hang' },
};
// The adapter binds globalThis.fetch at construction (before the QA server installs its provider mock), so the emulator route is installed at module load.
const EMU = STORAGE_QA ? createHranaEmulator({ token: QA_TURSO_TOKEN }) : null;
if (STORAGE_QA) { const nativeFetch = globalThis.fetch; globalThis.fetch = (url, init) => (new URL(String(url)).host === QA_TURSO_HOST ? EMU.fetch(url, init) : nativeFetch(url, init)); }
export async function installStorageQa({ ROOT, store }) {
  const emu = EMU; const drops = new Map(); const attempts = new Map(); const { checksumRecords, importMetadata } = await import(`${ROOT}/api/_lib/store-backup.js`); const { requireSession } = await import(`${ROOT}/api/_lib/auth.js`);
  const json = (res, c, d) => { res.statusCode = c; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(d)); };
  const sidOf = async (req, res) => { Object.assign(req, { query: {}, body: undefined }); Object.assign(res, { status(c) { res.statusCode = c; return res; }, json(d) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(d)); return res; } }); return requireSession(req, res); };
  const bundleFor = (sid, tag, n = 4) => { const records = Array.from({ length: n }, (_, i) => ({ key: `notif:${sid}:qa-${tag}-${i + 1}`, value: { owner: sid, id: `qa-${tag}-${i + 1}`, event: 'completed', at: 1765000000000 + i, readAt: null, severity: 'success', title: `QA record ${tag} ${i + 1}`, body: 'QA fixture (real notification shape)', n: i + 1 }, version: 1 })).sort((a, b) => (a.key < b.key ? -1 : 1)); return { schema: 'allrounder.metadata-export', schemaVersion: 1, exportedAt: new Date().toISOString(), owner: sid, sourceAdapter: 'qa', count: records.length, sha256: checksumRecords(records), records }; };
  const crashAt = (point, idx) => { let n = 0; return async (p, info) => { if (p === point && ++n === idx) throw Object.assign(new Error('simulated process death (QA)'), { simulatedCrash: true }); }; };
  const jlist = async sid => (await store.a.list(`importjournal:${sid}:`, 100)).map(r => ({ journalId: r.key.slice(`importjournal:${sid}:`.length), status: r.value.status, ops: Object.fromEntries(['planned', 'intent', 'confirmed', 'conflict', 'skipped_identical'].map(k => [k, r.value.ops.filter(o => o.state === k).length])), rollback: r.value.rollback ? { state: r.value.rollback.state, restored: Object.keys(r.value.rollback.ops || {}).length } : null, leaseActive: !!(r.value.lease && r.value.lease.until > Date.now()), startedAt: r.value.startedAt }));
  return {
    emu,
    route(url, init) { const u = new URL(String(url)); return u.host === QA_TURSO_HOST ? emu.fetch(url, init) : null; },
    consumeDrop(body) { const a = body?.action; attempts.set(a, (attempts.get(a) || 0) + 1); const n = drops.get(a) || 0; if (n > 0) { drops.set(a, n - 1); return true; } return false; }, // Phase 4.2g: Chromium silently re-sends a POST whose connection died before any response byte, so ONE lost response = TWO server attempts; `attempts` records the truth
    async handle(u, req, res) {
      const q = u.searchParams; const p = u.pathname;
      if (p === '/__st') {
        if (q.get('wipe')) { try { emu.db.exec('DELETE FROM kv'); } catch { /* table not created yet */ } drops.clear(); }
        if (q.get('clear') || q.get('wipe')) { emu.clearFaults(); emu.setToken(QA_TURSO_TOKEN); store.a.guard?.clear?.(); }
        if (q.get('rotate')) emu.setToken('server-side-rotated-token'); // adapter's token becomes invalid -> real 401 path
        const m = q.get('mode'); if (m) { if (!FAULTS[m]) return json(res, 400, { error: 'unknown mode' }); const mt = { health: 'SELECT 1', list: 'ORDER BY key', write: /^(INSERT INTO kv|UPDATE kv|DELETE FROM kv)/, update: 'UPDATE kv', all: undefined }[q.get('on') || 'all']; emu.setFault({ ...FAULTS[m], ...(mt ? { match: mt } : {}) }, q.get('times') ? Number(q.get('times')) : Infinity); }
        return json(res, 200, { ok: true, faults: 'set' });
      }
      if (p === '/__st_drop') { drops.set(q.get('action'), Number(q.get('n') || 1)); if (q.get('reset')) attempts.delete(q.get('action')); return json(res, 200, { ok: true, attempts: Object.fromEntries(attempts) }); }
      if (p === '/__st_stats') return json(res, 200, { ...emu.stats, attempts: Object.fromEntries(attempts), guard: store.a.guard?.status?.() || null, rows: (() => { try { return emu.db.prepare('SELECT COUNT(*) c FROM kv').get().c; } catch { return 0; } })() });
      const sid = await sidOf(req, res); if (!sid) return;
      if (p === '/__st_state') return json(res, 200, { sid, journals: await jlist(sid), notifKeys: (await store.a.list(`notif:${sid}:`, 5000)).map(r => r.key) });
      if (p === '/__st_peek') { const r = await store.a.get(q.get('key')); return json(res, 200, { exists: !!r, value: r?.value ?? null, version: r?.version ?? null }); }
      if (p === '/__st_seed') {
        const kind = q.get('kind');
        if (kind === 'bulk') { const n = Math.min(Number(q.get('n') || 600), 2000); for (let i = 0; i < n; i++) await store.a.putIfAbsent(`notif:${sid}:qa-bulk-${String(i).padStart(5, '0')}`, { owner: sid, id: `qa-bulk-${String(i).padStart(5, '0')}`, event: 'completed', at: 1765000000000 + i, readAt: null, severity: 'success', title: `bulk ${i}`, body: 'QA bulk fixture' }); return json(res, 200, { seeded: n }); }
        if (kind === 'other_owner') { const other = 'f'.repeat(24); await store.a.putIfAbsent(`mission:qa-other-m1`, { id: 'qa-other-m1', owner: other, title: 'OTHER OWNER SECRET MISSION' }); await store.a.putIfAbsent(`notif:${other}:qa-other-n1`, { owner: other, id: 'qa-other-n1', title: 'OTHER OWNER NOTE' }); const b = bundleFor(other, 'other', 2); try { await importMetadata(store.a, other, b, { hooks: { at: crashAt('after_mutation', 1) }, leaseMs: 1 }); } catch (e) { if (!e.simulatedCrash) throw e; } const js = await jlist(other); return json(res, 200, { other, journalId: js[0]?.journalId }); }
        const variant = q.get('variant') || 'applying_expired'; const tag = q.get('tag') || variant; const b = bundleFor(sid, tag); let crash = null; let leaseMs = 1; let hooks = {};
        if (variant === 'applying_expired') hooks = { at: crashAt('after_mutation', 2) };
        else if (variant === 'applying_live') { hooks = { at: crashAt('after_mutation', 2) }; leaseMs = 600000; }
        else if (variant === 'intent_unapplied') hooks = { at: crashAt('after_intent_persist', 2) };
        else if (variant === 'conflict') hooks = { at: crashAt('after_mutation', 2) };
        else if (variant === 'failed') hooks = { at: async (pt) => { if (pt === 'after_mutation' && !hooks.n) { hooks.n = 0; } if (pt === 'after_mutation' && ++hooks.n === 3) throw Object.assign(new Error('simulated storage failure (QA)'), { code: 'qa_failure' }); } };
        else if (variant === 'complete') { hooks = {}; leaseMs = 60000; }
        else return json(res, 400, { error: 'unknown variant' });
        let result = null; try { result = await importMetadata(store.a, sid, b, { hooks, leaseMs }); } catch (e) { if (!e.simulatedCrash) throw e; crash = true; }
        const js = (await jlist(sid)).sort((a, c) => c.startedAt - a.startedAt); const journalId = js[0]?.journalId;
        if (variant === 'conflict') { const k = b.records[1].key; const cur = await store.a.get(k); await store.a.compareAndSet(k, cur.version, { ...cur.value, title: 'CHANGED BY ANOTHER WRITER' }); }
        return json(res, 200, { variant, journalId, crashed: !!crash, status: result?.status || null, keys: b.records.map(r => r.key) });
      }
      return json(res, 404, { error: 'unknown QA endpoint' });
    },
  };
}
