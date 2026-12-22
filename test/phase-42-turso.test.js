// Turso adapter contract tests. Backend = MOCKED Hrana-over-HTTP server executing the adapter's REAL SQL on local SQLite (node:sqlite).
// This verifies SQL correctness and atomic semantics; it is NOT a live Turso test (no network, no account, no quota, no auth).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { TursoAdapter, TURSO_FAILURE_CLASSES } from '../api/_lib/turso-adapter.js';
import { TaskStore, MemoryAdapter, createTaskStoreFromEnv } from '../api/_lib/task-store.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { NotificationStore } from '../api/_lib/notifications.js';
import { describeStorage } from '../api/_lib/storage-health.js';
import { exportMetadata, importMetadata } from '../api/_lib/store-backup.js';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const TOKEN = 'turso_SECRET_token_do_not_leak';
const arg = a => (a.type === 'null' ? null : a.type === 'integer' ? Number(a.value) : a.value);
const cellOf = v => (v === null ? { type: 'null' } : typeof v === 'number' || typeof v === 'bigint' ? { type: 'integer', value: String(v) } : { type: 'text', value: String(v) });
const okRes = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
function tursoServer({ hooks = {} } = {}) {
  const db = new DatabaseSync(':memory:'); const log = []; let n = 0;
  const f = async (url, init) => {
    const body = JSON.parse(init.body); const hdr = init.headers.authorization; n++; log.push({ url, hdr, body });
    if (init.signal?.aborted) throw new Error('aborted');
    if (hooks.before) { const o = await hooks.before({ n, body, init, db }); if (o) return o; }
    if (hdr !== `Bearer ${TOKEN}`) return okRes({ error: 'unauthorized' }, 401);
    const results = [];
    for (const r of body.requests) {
      if (r.type === 'close') { results.push({ type: 'ok', response: { type: 'close' } }); continue; }
      try {
        const st = db.prepare(r.stmt.sql); const args = (r.stmt.args || []).map(arg);
        if (/^\s*(SELECT)/i.test(r.stmt.sql)) { const rows = st.setReturnArrays ? (st.setReturnArrays(true), st.all(...args)) : st.all(...args); results.push({ type: 'ok', response: { type: 'execute', result: { cols: [], rows: rows.map(x => x.map(cellOf)), affected_row_count: 0 } } }); }
        else { const o = st.run(...args); results.push({ type: 'ok', response: { type: 'execute', result: { cols: [], rows: [], affected_row_count: Number(o.changes) } } }); }
      } catch (e) { results.push({ type: 'error', error: { message: String(e.message), code: 'SQLITE_ERROR' } }); }
    }
    if (hooks.after) { const o = await hooks.after({ n, body, db }); if (o) return o; }
    return okRes({ baton: null, base_url: null, results });
  };
  return { f, db, log };
}
const mk = (srv, o = {}) => new TursoAdapter({ url: 'libsql://mock-db-org.turso.io', token: TOKEN, fetchImpl: srv.f, ...o });

test('[MOCKED] 1-3,6: basic read/write, missing record, duplicate putIfAbsent, invalid versions', async () => {
  const a = mk(tursoServer()); assert.equal(a.durable, true); assert.equal(a.sharedAcrossInstances, true);
  assert.equal(await a.get('nope'), null);
  assert.deepEqual(await a.putIfAbsent('k:1', { a: 1, nested: { b: [1, 2] } }), { ok: true, version: 1 }); assert.deepEqual(await a.putIfAbsent('k:1', { a: 2 }), { ok: false });
  assert.deepEqual(await a.get('k:1'), { value: { a: 1, nested: { b: [1, 2] } }, version: 1 });
  for (const v of [0, -1, 1.5, NaN, '1', null, undefined]) assert.deepEqual(await a.compareAndSet('k:1', v, { x: 1 }), { ok: false }, String(v));
  assert.deepEqual((await a.get('k:1')).version, 1, 'invalid versions changed nothing');
});
test('[MOCKED] 4-5: version-checked CAS is atomic across independent adapter instances; mismatch refused', async () => {
  const srv = tursoServer(); const a = mk(srv); const b = mk(srv); await a.putIfAbsent('c', { n: 0 });
  assert.deepEqual(await a.compareAndSet('c', 1, { n: 1 }), { ok: true, version: 2 }); assert.deepEqual(await b.compareAndSet('c', 1, { n: 99 }), { ok: false }, 'stale writer refused'); assert.deepEqual(await b.compareAndSet('missing', 1, {}), { ok: false });
  const rs = await Promise.all([a, b, a, b, a, b].map((x, i) => x.compareAndSet('c', 2, { n: 10 + i }))); assert.equal(rs.filter(r => r.ok).length, 1); assert.equal((await a.get('c')).version, 3);
  assert.ok(srv.log.some(l => l.body.requests[0]?.stmt?.sql?.includes('WHERE key = ? AND version = ?')), 'CAS is one conditional UPDATE, not read-then-write');
  assert.ok(!srv.log.some(l => /BEGIN|COMMIT/i.test(l.body.requests[0]?.stmt?.sql || '')));
});
test('[MOCKED] 7-8: prefix isolation (adapter prefix, LIKE-wildcards literal) and deterministic pagination', async () => {
  const srv = tursoServer(); const a = mk(srv, { prefix: 'app1:' }); const b = mk(srv, { prefix: 'app2:' });
  for (let i = 0; i < 7; i++) await a.putIfAbsent(`k:${i}`, { i }); await a.putIfAbsent('k%:x', { w: 1 }); await a.putIfAbsent('k_:y', { w: 2 }); await a.putIfAbsent('z:1', {}); await b.putIfAbsent('k:0', { other: true });
  const all = await a.list('k:'); assert.deepEqual(all.map(x => x.key), ['k:0', 'k:1', 'k:2', 'k:3', 'k:4', 'k:5', 'k:6']);
  assert.deepEqual((await a.list('k%:')).map(x => x.key), ['k%:x']); assert.deepEqual((await a.list('k_:')).map(x => x.key), ['k_:y']); assert.deepEqual((await b.list('k:')).map(x => x.value), [{ other: true }]);
  const seen = []; let after = null; for (;;) { const page = await a.list('k:', 3, { after }); if (!page.length) break; seen.push(...page.map(x => x.key)); after = page.at(-1).key; } assert.deepEqual(seen, all.map(x => x.key), 'pages are contiguous, ordered, with no repeats');
  assert.equal((await a.list('', 100)).length, 10); assert.deepEqual(await a.list('none:'), []);
});
test('[MOCKED] 9-10: ownership enforced by TaskStore on shared backend; malformed/corrupt rows rejected', async () => {
  const srv = tursoServer(); const ts = new TaskStore(mk(srv)); await ts.createTask('ownerA', { id: 'task-1', state: 'created', title: 'T' });
  assert.equal(await ts.getTask('ownerB', 'task-1'), null); assert.equal((await ts.getTask('ownerA', 'task-1')).id, 'task-1');
  srv.db.prepare('INSERT OR REPLACE INTO kv(key,value,version,updated_at) VALUES(?,?,?,0)').run('allrounder:bad:1', 'not json', 1); await assert.rejects(ts.a.get('bad:1'), x => x.code === 'storage_corrupt_record'); await assert.rejects(ts.a.list('bad:'), x => x.code === 'storage_corrupt_record');
  for (const ver of [0, -3]) assert.throws(() => srv.db.prepare('INSERT OR REPLACE INTO kv(key,value,version,updated_at) VALUES(?,?,?,0)').run('allrounder:bad:2', '{}', ver), /CHECK/, 'schema itself refuses invalid versions');
  for (const body of [null, {}, { results: 'x' }, { results: [] }]) await assert.rejects(mk(tursoServer({ hooks: { before: () => okRes(body) } })).get('k'), x => x.code === 'storage_bad_response', JSON.stringify(body));
  await assert.rejects(mk(tursoServer({ hooks: { before: () => okRes({ results: [{ type: 'ok' }, { type: 'ok' }] }) } })).get('k'), x => x.code === 'storage_bad_response');
});
test('[MOCKED] 11-14: network error, timeout, auth failure, quota exhaustion are classified, redacted, and fail closed', async () => {
  await assert.rejects(mk(tursoServer({ hooks: { before: () => { throw new Error(`ECONNRESET ${TOKEN}`); } } })).get('k'), x => x.code === 'storage_unavailable' && !x.message.includes(TOKEN));
  await assert.rejects(mk(tursoServer({ hooks: { before: ({ init }) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('x')))) } }), { timeoutMs: 20 }).get('k'), x => x.code === 'storage_timeout');
  const bad = new TursoAdapter({ url: 'https://mock.turso.io', token: 'wrong', fetchImpl: tursoServer().f }); await assert.rejects(bad.get('k'), x => x.code === 'storage_auth_failed' && !x.message.includes('wrong'));
  for (const [h, code] of [[() => okRes({ error: `x ${TOKEN}` }, 500), 'storage_unavailable'], [() => okRes({}, 429), 'storage_rate_limited'], [() => okRes({ error: 'database is blocked: monthly quota exceeded' }, 429), 'storage_quota_exhausted'], [() => okRes({ results: Array(5).fill({ type: 'error', error: { code: 'BLOCKED', message: `Operation was blocked: monthly rows written exceeded ${TOKEN}` } }) }), 'storage_quota_exhausted'], [() => okRes({}, 403), 'storage_auth_failed']])
    await assert.rejects(mk(tursoServer({ hooks: { before: h } })).putIfAbsent('k', {}), x => x.code === code && !JSON.stringify(x).includes(TOKEN), code);
  assert.ok(TURSO_FAILURE_CLASSES.includes('storage_quota_exhausted'));
  const ts = new TaskStore(mk(tursoServer({ hooks: { before: () => okRes({}, 503) } }))); await assert.rejects(ts.getTask('o', 'task-1'), x => x.code === 'storage_unavailable'); assert.equal(ts.a.kind, 'turso-libsql', 'no silent fallback to memory');
  for (const url of ['http://x.io', 'https://u:p@x.io', '', undefined]) assert.throws(() => new TursoAdapter({ url, token: 't' }), x => x.code === 'not_configured' && !x.message.includes('u:p'));
  assert.throws(() => new TursoAdapter({ url: 'https://x.turso.io' }), x => x.code === 'not_configured');
});
test('[MOCKED] 15-16: interrupted operation (response lost after commit) then reconnection: state is consistent and retries are safe', async () => {
  let lose = true; const srv = tursoServer({ hooks: { after: () => { if (lose) { lose = false; throw new Error('connection dropped after commit'); } } } }); const a = mk(srv);
  await a.migrate().catch(() => {}); // first pipeline's response is dropped; migration is idempotent
  await a.migrate(); lose = true;
  await assert.rejects(a.putIfAbsent('i:1', { v: 1 }), x => x.code === 'storage_unavailable', 'caller is told the outcome is unknown'); const b = mk(srv);
  assert.deepEqual(await b.get('i:1'), { value: { v: 1 }, version: 1 }, 'the write did commit; a fresh connection sees it');
  assert.deepEqual(await a.putIfAbsent('i:1', { v: 1 }), { ok: false }, 'retry is a harmless no-op, not a duplicate');
  assert.equal((await a.health()).reachable, true);
});
test('[MOCKED] 19-20: migration is idempotent and versioned; rollback requires explicit confirmation and is recoverable via export', async () => {
  const srv = tursoServer(); const a = mk(srv); assert.deepEqual(await a.migrate(), { schemaVersion: 1 }); await a.migrate();
  assert.equal(srv.db.prepare('SELECT COUNT(*) c FROM schema_migrations').get().c, 1); await a.putIfAbsent('mission:m1', { owner: 'o1', mission: { id: 'm1', state: 'draft', title: 'X' } });
  const bundle = await exportMetadata(a, 'o1'); await assert.rejects(a.rollbackMigration(), x => x.code === 'confirmation_required'); assert.equal((await a.get('mission:m1')).version, 1, 'nothing dropped without confirmation');
  await a.rollbackMigration({ confirm: 'DROP kv' }); assert.throws(() => srv.db.prepare('SELECT * FROM kv').all()); assert.equal(await a.get('mission:m1'), null, 'adapter re-migrates an empty schema');
  const r = await importMetadata(a, 'o1', bundle); assert.equal(r.status, 'imported'); assert.equal((await a.get('mission:m1')).value.mission.title, 'X');
});
test('[MOCKED] 17-18: restart recovery with two independent store instances; duplicate task execution prevented; notifications deduped', async () => {
  const srv = tursoServer(); const owner = 'c'.repeat(24);
  const s1 = new TaskStore(mk(srv)); const ms1 = new MissionStore(s1); const n1 = new NotificationStore(s1.a);
  const m = await ms1.create(owner, { title: 'Turso mission', goal: 'survive restart' }); await ms1.addCheckpoint(owner, m.id, 'cp1'); await ms1.linkRun(owner, m.id, { id: 'run-9', title: 'R', state: 'waiting_for_approval' });
  await n1.emit(owner, { event: 'ready_for_approval', missionId: m.id, runId: 'run-9', title: 'Turso mission' });
  const claims = await Promise.all([s1, new TaskStore(mk(srv)), new TaskStore(mk(srv))].map(s => s.claim(owner, 'step-A', 'task-A'))); assert.equal(claims.filter(c => c.claimed).length, 1, 'only one instance may execute the step');
  const s2 = new TaskStore(mk(srv)); const ms2 = new MissionStore(s2); const n2 = new NotificationStore(s2.a);
  const back = await ms2.get(owner, m.id); assert.equal(back.title, 'Turso mission'); assert.equal(back.checkpoints.length, 1); assert.equal(back.linkedRuns[0].runId, 'run-9'); assert.equal(await ms2.get('d'.repeat(24), m.id), null);
  assert.equal((await n2.emit(owner, { event: 'ready_for_approval', missionId: m.id, runId: 'run-9', title: 'Turso mission' })).duplicate, true);
  assert.equal((await s2.claim(owner, 'step-A', 'task-A')).claimed, false);
  assert.equal((await s2.consumeNonce('a1'.repeat(10))).consumed, true); assert.equal((await new TaskStore(mk(srv)).consumeNonce('a1'.repeat(10))).consumed, false, 'approval nonce is single-use across instances');
  assert.equal((await describeStorage(s2, { env: { TASK_STORE: 'turso', TURSO_DATABASE_URL: 'x', TURSO_AUTH_TOKEN: 'y' } })).status, 'durable_shared');
});
test('[MOCKED] env selection: turso is opt-in, fails closed when unconfigured, health states earned by live check, no credentials leaked', async () => {
  assert.throws(() => createTaskStoreFromEnv({ TASK_STORE: 'turso' }), x => x.code === 'not_configured');
  const ts = createTaskStoreFromEnv({ TASK_STORE: 'turso', TURSO_DATABASE_URL: 'libsql://db-org.turso.io', TURSO_AUTH_TOKEN: TOKEN }); assert.equal(ts.info.scope, 'global'); assert.equal(ts.info.durable, true);
  assert.equal((await describeStorage(ts, { env: { TASK_STORE: 'turso' }, check: false })).status, 'configured_unreachable');
  const env = { TASK_STORE: 'turso', TURSO_DATABASE_URL: 'https://mock.turso.io', TURSO_AUTH_TOKEN: TOKEN };
  const q = await describeStorage(new TaskStore(mk(tursoServer({ hooks: { before: () => okRes({ error: 'database is blocked: monthly quota exceeded' }, 429) } }))), { env }); assert.equal(q.status, 'failed'); assert.equal(q.health.failureClass, 'storage_quota_exhausted'); assert.match(q.label, /quota exhausted/); assert.ok(!JSON.stringify(q).includes(TOKEN)); assert.ok(!JSON.stringify(q).includes('turso.io'));
  assert.equal((await describeStorage(new TaskStore(new MemoryAdapter()), { env })).status, 'not_configured');
  assert.equal((await describeStorage(new TaskStore(mk(tursoServer())), { env })).status, 'durable_shared');
});

// ---- Phase 4.2c additions (MOCKED: real SQLite behind a fake HTTP endpoint; NOT live Turso) ----
import { exportMetadata as exportAll, checksumRecords as csum } from '../api/_lib/store-backup.js';
import { classifyHttp } from '../api/_lib/turso-adapter.js';
test('[MOCKED] 4.2c Turso: complete paginated export across several SQL pages (999/1000/1001/2500), deterministic order, checksum verified', async () => {
  for (const n of [999, 1000, 1001, 2500]) {
    const a = mk(tursoServer(), { maxListLimit: 1000 }); for (let i = 0; i < n; i++) await a.putIfAbsent(`notif:o:n${String(i).padStart(5, '0')}`, { owner: 'o', i });
    const b = await exportAll(a, 'o', { pageSize: 1000 }); assert.equal(b.count, n); assert.equal(b.completeness.complete, true); assert.equal(b.sha256, csum(b.records)); assert.equal(new Set(b.records.map(r => r.key)).size, n);
  }
});
test('[MOCKED] 4.2c Turso: a failure halfway through pagination rejects the export (no apparently-successful partial backup)', async () => {
  let reads = 0; const srv = tursoServer({ hooks: { before: ({ body }) => { if (/SELECT key, value, version/.test(JSON.stringify(body)) && ++reads === 3) return okRes({ error: 'down' }, 503); } } });
  const a = mk(srv, { readRetries: 0 }); for (let i = 0; i < 30; i++) await a.putIfAbsent(`notif:o:n${i}`, { owner: 'o', i }); await assert.rejects(exportAll(a, 'o', { pageSize: 10 }), x => x.code === 'storage_unavailable');
});
test('[MOCKED] 4.2c Turso: failure classification is by wording/status, NOT "429 = quota"', async () => {
  assert.equal(classifyHttp(429, ''), 'storage_rate_limited'); assert.equal(classifyHttp(429, 'Too Many Requests'), 'storage_rate_limited');
  assert.equal(classifyHttp(429, 'database is blocked: monthly rows read exceeded'), 'storage_quota_exhausted'); assert.equal(classifyHttp(402, 'quota'), 'storage_quota_exhausted'); assert.equal(classifyHttp(402, ''), 'storage_unavailable', 'an unexplained 402 is not guessed to be a quota');
  assert.equal(classifyHttp(401, 'x'), 'storage_auth_failed'); assert.equal(classifyHttp(403, 'blocked'), 'storage_auth_failed', 'auth wins over wording'); assert.equal(classifyHttp(500, ''), 'storage_unavailable'); assert.equal(classifyHttp(503, 'blocked'), 'storage_unavailable', '5xx stays an outage');
  const mkSrv = (resp, extra = {}) => mk(tursoServer({ hooks: { before: resp } }), { sleep: async () => {}, ...extra });
  await assert.rejects(mkSrv(() => okRes({ results: [] }, 200)).get('k'), x => x.code === 'storage_bad_response', 'malformed');
  await assert.rejects(mkSrv(() => ({ ok: true, status: 200, json: async () => { throw new Error('not json'); } })).get('k'), x => x.code === 'storage_bad_response');
});
test('[MOCKED] 4.2c Turso: reads retry a bounded number of times on rate limit/timeout; quota and auth never retry; writes never auto-retry', async () => {
  let n = 0; const slept = []; const flaky = mk(tursoServer({ hooks: { before: ({ body }) => (/SELECT value/.test(JSON.stringify(body)) && ++n <= 2 ? okRes({}, 429) : undefined) } }), { sleep: async ms => { slept.push(ms); } }); await flaky.migrate(); assert.equal(await flaky.get('missing'), null); assert.equal(slept.length, 2, 'two backoffs, then success');
  let m = 0; const always = mk(tursoServer({ hooks: { before: ({ body }) => (/SELECT value/.test(JSON.stringify(body)) ? (m++, okRes({}, 429)) : undefined) } }), { sleep: async () => {} }); await always.migrate(); await assert.rejects(always.get('k'), x => x.code === 'storage_rate_limited'); assert.equal(m, 3, '1 try + 2 retries, then stop');
  let q = 0; const quota = mk(tursoServer({ hooks: { before: ({ body }) => (/SELECT value/.test(JSON.stringify(body)) ? (q++, okRes({ error: 'database blocked' }, 429)) : undefined) } }), { sleep: async () => {} }); await quota.migrate(); await assert.rejects(quota.get('k'), x => x.code === 'storage_quota_exhausted'); assert.equal(q, 1, 'quota exhaustion is never retried');
  let w = 0; const wr = mk(tursoServer({ hooks: { before: ({ body }) => (/INSERT INTO kv/.test(JSON.stringify(body)) ? (w++, okRes({}, 429)) : undefined) } }), { sleep: async () => {} }); await wr.migrate(); await assert.rejects(wr.putIfAbsent('k', {}), x => x.code === 'storage_rate_limited'); assert.equal(w, 1, 'a write whose outcome may be unknown is not blindly replayed');
  let t = 0; const tmo = mk(tursoServer({ hooks: { before: ({ body, init }) => (/SELECT value/.test(JSON.stringify(body)) ? (t++, new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('x'))))) : undefined) } }), { timeoutMs: 15, sleep: async () => {} }); await tmo.migrate(); await assert.rejects(tmo.get('k'), x => x.code === 'storage_timeout'); assert.equal(t, 3);
});
