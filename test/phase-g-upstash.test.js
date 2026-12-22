// Upstash adapter against a MOCKED Redis REST endpoint (SET NX / GET / EVAL CAS / SCAN / MGET semantics). NOT a live Upstash test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { UpstashAdapter, upstashFromEnv } from '../api/_lib/upstash-adapter.js';
import { createTaskStoreFromEnv } from '../api/_lib/task-store.js';
function mockRedis({ fail = null } = {}) {
  const m = new Map(); const seen = []; const f = async (url, init) => { const a = JSON.parse(init.body); seen.push({ url, auth: init.headers.authorization, a }); if (fail) return { ok: fail < 500 ? false : false, status: fail, json: async () => ({ error: 'ERR' }) }; const [c, ...r] = a; const res = x => ({ ok: true, status: 200, json: async () => ({ result: x }) });
    if (c === 'GET') return res(m.get(r[0]) ?? null); if (c === 'SET') { if (r[2] === 'NX' && m.has(r[0])) return res(null); m.set(r[0], r[1]); return res('OK'); }
    if (c === 'EVAL') { const k = r[2]; const cur = m.get(k); if (!cur) return res(0); if (JSON.parse(cur).v !== Number(r[3])) return res(0); m.set(k, r[4]); return res(1); }
    if (c === 'SCAN') { const pat = r[2].replace(/\\(.)/g, '$1').replace(/\*$/, ''); return res(['0', [...m.keys()].filter(k => k.startsWith(pat))]); } if (c === 'MGET') return res(r.map(k => m.get(k) ?? null)); return { ok: false, status: 400, json: async () => ({ error: 'unknown' }) }; };
  return { f, m, seen };
}
test('upstash adapter honours the adapter contract: putIfAbsent, versioned compareAndSet (atomic), get, list by prefix', async () => {
  const r = mockRedis(); const a = new UpstashAdapter({ url: 'https://x.upstash.io', token: 'tok', fetchImpl: r.f }); assert.equal(a.durable, true); assert.equal(a.sharedAcrossInstances, true);
  assert.deepEqual(await a.putIfAbsent('k:1', { a: 1 }), { ok: true, version: 1 }); assert.deepEqual(await a.putIfAbsent('k:1', { a: 2 }), { ok: false }); assert.deepEqual(await a.get('k:1'), { value: { a: 1 }, version: 1 }); assert.equal(await a.get('nope'), null);
  assert.deepEqual(await a.compareAndSet('k:1', 1, { a: 3 }), { ok: true, version: 2 }); assert.deepEqual(await a.compareAndSet('k:1', 1, { a: 4 }), { ok: false }, 'stale version refused'); assert.deepEqual(await a.compareAndSet('missing', 1, {}), { ok: false });
  await a.putIfAbsent('k:2', { b: 1 }); await a.putIfAbsent('z:1', { c: 1 }); const l = await a.list('k:'); assert.deepEqual(l.map(x => x.key).sort(), ['k:1', 'k:2']); assert.equal(l.find(x => x.key === 'k:1').version, 2); assert.equal((await a.list('k:', 1)).length, 1); assert.deepEqual(await a.list('none:'), []);
  const rs = await Promise.all([1, 2, 3].map(i => a.compareAndSet('k:2', 1, { b: i }))); assert.equal(rs.filter(x => x.ok).length, 1, 'only one concurrent writer wins');
});
test('upstash adapter: token only in the Authorization header; failures map to storage_* codes; bad config refused; env selection is opt-in and never silently falls back', async () => {
  const r = mockRedis(); const a = new UpstashAdapter({ url: 'https://x.upstash.io', token: 'secret-token', fetchImpl: r.f }); await a.get('k'); assert.equal(r.seen[0].auth, 'Bearer secret-token'); assert.ok(!JSON.stringify(r.seen[0].a).includes('secret-token'));
  for (const [st, code] of [[401, 'storage_auth_failed'], [500, 'storage_unavailable']]) await assert.rejects(new UpstashAdapter({ url: 'https://x.upstash.io', token: 't', fetchImpl: mockRedis({ fail: st }).f }).get('k'), x => x.code === code && !x.message.includes('t\''), String(st));
  await assert.rejects(new UpstashAdapter({ url: 'https://x.upstash.io', token: 't', fetchImpl: async () => { throw new Error('ECONNRESET secret-token'); } }).get('k'), x => x.code === 'storage_unavailable' && !x.message.includes('secret'));
  assert.throws(() => new UpstashAdapter({ url: 'http://insecure', token: 't' }), x => x.code === 'not_configured'); assert.throws(() => new UpstashAdapter({ url: 'https://x' }), x => x.code === 'not_configured');
  assert.equal(createTaskStoreFromEnv({}).info.adapter, 'memory'); assert.throws(() => createTaskStoreFromEnv({ TASK_STORE: 'upstash' }), x => x.code === 'not_configured'); const ts = createTaskStoreFromEnv({ TASK_STORE: 'upstash', KV_REST_API_URL: 'https://x.upstash.io', KV_REST_API_TOKEN: 't' }); assert.equal(ts.info.scope, 'global'); assert.equal(ts.info.durable, true); assert.equal(upstashFromEnv({ UPSTASH_REDIS_REST_URL: 'https://u.io', UPSTASH_REDIS_REST_TOKEN: 't' }).url, 'https://u.io');
});
