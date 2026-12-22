// Phase 4.2 storage tests. ALL against a MOCKED Redis-compatible REST endpoint (deterministic fault injection). NOT live Upstash.
import { importApproved } from '../test-support/import-approval.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { UpstashAdapter, STORAGE_FAILURE_CLASSES } from '../api/_lib/upstash-adapter.js';
import { TaskStore, MemoryAdapter } from '../api/_lib/task-store.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { NotificationStore } from '../api/_lib/notifications.js';
import { describeStorage } from '../api/_lib/storage-health.js';
import { exportMetadata, importMetadata, rollbackImport, validateImport, checksumRecords } from '../api/_lib/store-backup.js';

const TOKEN = 'tok_SECRET_do_not_leak_123';
const res = (x, status = 200) => ({ ok: status < 400, status, json: async () => x });
/** Mock Redis server shared by any number of adapter instances. `hooks` inject faults per command. */
function redis({ pageSize = 1000, dupScan = false, hooks = {} } = {}) {
  const m = new Map(); const calls = [];
  const f = async (url, init) => {
    const a = JSON.parse(init.body); const [c, ...r] = a; calls.push({ url, auth: init.headers.authorization, a });
    if (init.signal?.aborted) throw new Error('aborted');
    if (hooks[c]) { const out = await hooks[c]({ a, init, m }); if (out !== undefined) return out; }
    if (c === 'PING') return res({ result: 'PONG' });
    if (c === 'GET') return res({ result: m.get(r[0]) ?? null });
    if (c === 'SET') { if (r[2] === 'NX' && m.has(r[0])) return res({ result: null }); m.set(r[0], r[1]); return res({ result: 'OK' }); }
    if (c === 'EVAL') { const k = r[2]; const cur = m.get(k); if (!cur) return res({ result: 0 }); let o; try { o = JSON.parse(cur); } catch { return res({ result: 0 }); } if (o.v !== Number(r[3])) return res({ result: 0 }); m.set(k, r[4]); return res({ result: 1 }); }
    if (c === 'SCAN') { const pat = r[2].replace(/\\(.)/g, '$1').replace(/\*$/, ''); const all = [...m.keys()].filter(k => k.startsWith(pat)).sort(); const start = Number(r[0]); const page = all.slice(start, start + pageSize); const next = start + pageSize >= all.length ? '0' : String(start + pageSize); return res({ result: [next, dupScan ? [...page, ...page] : page] }); }
    if (c === 'MGET') return res({ result: r.map(k => m.get(k) ?? null) });
    return res({ error: 'unknown command' }, 400);
  };
  return { f, m, calls };
}
const mk = (srv, o = {}) => new UpstashAdapter({ url: 'https://mock.upstash.io', token: TOKEN, fetchImpl: srv.f, ...o });

test('[MOCKED] 1-2: HTTP 401/403 -> storage_auth_failed, HTTP 5xx and 429 -> classified, token never in message', async () => {
  for (const [st, code] of [[401, 'storage_auth_failed'], [403, 'storage_auth_failed'], [500, 'storage_unavailable'], [503, 'storage_unavailable'], [429, 'storage_rate_limited']]) {
    const a = mk(redis({ hooks: { GET: () => res({ error: `denied ${TOKEN}` }, st) } }));
    await assert.rejects(a.get('k'), x => x.code === code && !x.message.includes(TOKEN) && !JSON.stringify(x).includes(TOKEN), String(st));
  }
  assert.ok(STORAGE_FAILURE_CLASSES.includes('storage_timeout'));
});
test('[MOCKED] 3-4: timeout and aborted/reset requests fail closed with distinct classes (no silent fallback)', async () => {
  const slow = mk(redis({ hooks: { GET: ({ init }) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))) } }), { timeoutMs: 20 });
  await assert.rejects(slow.get('k'), x => x.code === 'storage_timeout');
  const reset = mk(redis({ hooks: { GET: () => { throw new Error(`ECONNRESET ${TOKEN}`); } } }));
  await assert.rejects(reset.get('k'), x => x.code === 'storage_unavailable' && !x.message.includes(TOKEN));
  const store = new TaskStore(reset); await assert.rejects(store.getTask('o', 't1'), x => x.code === 'storage_unavailable', 'TaskStore propagates, never substitutes memory');
  assert.equal(store.info.durable, true); assert.equal(store.a.kind, 'upstash-redis');
});
test('[MOCKED] 5-6: malformed JSON responses and invalid stored records are rejected with coded errors', async () => {
  for (const body of [null, 'oops', [], {}, { nothing: 1 }]) await assert.rejects(mk(redis({ hooks: { GET: () => ({ ok: true, status: 200, json: async () => body }) } })).get('k'), x => x.code === 'storage_bad_response', JSON.stringify(body));
  await assert.rejects(mk(redis({ hooks: { GET: () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } }) } })).get('k'), x => x.code === 'storage_bad_response');
  for (const raw of ['not json', '{"v":"x","value":1}', '{"value":1}', '{"v":0,"value":1}', '[1]', '{"v":1}']) { const srv = redis(); srv.m.set('allrounder:k', raw); await assert.rejects(mk(srv).get('k'), x => x.code === 'storage_corrupt_record', raw); }
  const srv = redis(); srv.m.set('allrounder:p:1', JSON.stringify({ v: 1, value: 1 })); srv.m.set('allrounder:p:2', 'garbage'); await assert.rejects(mk(srv).list('p:'), x => x.code === 'storage_corrupt_record');
  await assert.rejects(mk(redis({ hooks: { SCAN: () => res({ result: 'bad' }) } })).list('p:'), x => x.code === 'storage_bad_response');
  await assert.rejects(mk(redis({ hooks: { SCAN: () => res({ result: ['1', ['allrounder:p:1']] }) } })).list('p:', 100000), x => x.code === 'storage_bad_response', 'non-terminating SCAN is bounded');
});
test('[MOCKED] 7: concurrent compare-and-set from two independent adapter instances: exactly one winner', async () => {
  const srv = redis(); const a = mk(srv); const b = mk(srv); await a.putIfAbsent('c', { n: 0 });
  const rs = await Promise.all([a, b, a, b, a].map((x, i) => x.compareAndSet('c', 1, { n: i + 1 }))); assert.equal(rs.filter(r => r.ok).length, 1);
  assert.equal((await b.get('c')).version, 2); assert.deepEqual(await a.compareAndSet('c', 0, {}), { ok: false }); assert.deepEqual(await a.compareAndSet('c', 1.5, {}), { ok: false });
  const ts = new TaskStore(a); const t = { id: 'task-x1', state: 'created', title: 't' }; await ts.createTask('o', t).catch(() => {});
});
test('[MOCKED] 8-9: SCAN across many pages, duplicate SCAN keys deduplicated, limit respected, deterministic order', async () => {
  const srv = redis({ pageSize: 3, dupScan: true }); const a = mk(srv); for (let i = 0; i < 10; i++) await a.putIfAbsent(`k:${String(i).padStart(2, '0')}`, { i });
  const all = await a.list('k:', 100); assert.equal(all.length, 10); assert.equal(new Set(all.map(x => x.key)).size, 10); assert.deepEqual(all.map(x => x.key), [...all.map(x => x.key)].sort());
  assert.equal((await a.list('k:', 4)).length, 4); assert.ok(srv.calls.filter(c => c.a[0] === 'SCAN').length >= 2);
});
test('[MOCKED] 10: partial MGET results (key vanished between SCAN and MGET) are skipped, not crashed; wrong-length MGET rejected', async () => {
  const srv = redis({ hooks: { MGET: ({ a, m }) => { m.delete(a[1]); } } }); const a = mk(srv); await a.putIfAbsent('p:1', { x: 1 }); await a.putIfAbsent('p:2', { x: 2 });
  assert.deepEqual((await a.list('p:')).map(x => x.key), ['p:2']);
});
test('[MOCKED] 10b: MGET of the wrong length is rejected', async () => {
  const srv = redis({ hooks: { MGET: () => res({ result: [] }) } }); const a = mk(srv); await a.putIfAbsent('p:1', { x: 1 });
  await assert.rejects(a.list('p:'), x => x.code === 'storage_bad_response');
});
test('[MOCKED] 11: storage outage then restart/reconnect: new adapter instance sees prior data; failed writes did not partially persist', async () => {
  let down = false; const srv = redis({ hooks: { SET: () => (down ? res({ error: 'down' }, 503) : undefined), GET: () => (down ? res({ error: 'down' }, 503) : undefined) } });
  const a = mk(srv); assert.deepEqual(await a.putIfAbsent('r:1', { v: 'before' }), { ok: true, version: 1 });
  down = true; await assert.rejects(a.putIfAbsent('r:2', { v: 'during' }), x => x.code === 'storage_unavailable'); await assert.rejects(a.get('r:1'), x => x.code === 'storage_unavailable');
  down = false; const b = mk(srv); assert.deepEqual(await b.get('r:1'), { value: { v: 'before' }, version: 1 }); assert.equal(await b.get('r:2'), null); assert.equal((await a.health()).reachable, true);
});
test('[MOCKED] 12: prefix isolation (adapter prefix, list prefix, glob characters escaped)', async () => {
  const srv = redis(); const a = mk(srv, { prefix: 'app1:' }); const b = mk(srv, { prefix: 'app2:' }); await a.putIfAbsent('k:1', { o: 'a' }); await b.putIfAbsent('k:1', { o: 'b' }); await a.putIfAbsent('k*:2', { o: 'glob' }); await a.putIfAbsent('kx:3', { o: 'x' });
  assert.deepEqual((await a.get('k:1')).value, { o: 'a' }); assert.deepEqual((await b.get('k:1')).value, { o: 'b' }); assert.deepEqual((await a.list('k:')).map(x => x.key), ['k:1']); assert.deepEqual((await a.list('k*:')).map(x => x.key), ['k*:2']); assert.equal((await b.list('')).length, 1);
});
test('[MOCKED] 13: credential redaction: constructor rules, errors, health, capability report', async () => {
  assert.throws(() => new UpstashAdapter({ url: 'https://user:pw@x.upstash.io', token: 't' }), x => x.code === 'not_configured' && !x.message.includes('pw'));
  for (const url of ['http://x.io', 'ftp://x', 'x.io', '', undefined]) assert.throws(() => new UpstashAdapter({ url, token: 't' }), x => x.code === 'not_configured');
  const srv = redis({ hooks: { GET: () => res({ error: `bad token ${TOKEN}` }, 500) } }); const a = mk(srv); await assert.rejects(a.get('k'), x => !x.message.includes(TOKEN));
  const rep = await describeStorage(new TaskStore(a), { env: { TASK_STORE: 'upstash', UPSTASH_REDIS_REST_URL: 'https://mock.upstash.io', UPSTASH_REDIS_REST_TOKEN: TOKEN } }); assert.ok(!JSON.stringify(rep).includes(TOKEN)); assert.ok(!JSON.stringify(rep).includes('mock.upstash.io'));
});

test('[MOCKED] capability report: states are earned by a live check, never by env vars alone', async () => {
  const mem = await describeStorage(new TaskStore(new MemoryAdapter()), { env: {} }); assert.equal(mem.status, 'local_only'); assert.equal(mem.capabilities.durable, false); assert.equal(mem.capabilities.sharedAcrossInstances, 'process');
  const wanted = await describeStorage(new TaskStore(new MemoryAdapter()), { env: { TASK_STORE: 'upstash', UPSTASH_REDIS_REST_URL: 'https://x.io', UPSTASH_REDIS_REST_TOKEN: 't' } }); assert.equal(wanted.status, 'not_configured', 'env vars present but memory is what the app really uses');
  const srv = redis(); const a = mk(srv); const ts = new TaskStore(a);
  assert.equal((await describeStorage(ts, { env: { TASK_STORE: 'upstash' }, check: false })).status, 'configured_unreachable', 'unverified is not healthy');
  const ok = await describeStorage(ts, { env: { TASK_STORE: 'upstash' } }); assert.equal(ok.status, 'durable_shared'); assert.equal(ok.capabilities.atomicCompareAndSet, true); assert.equal(ok.verifiedLive, false);
  const bad = await describeStorage(new TaskStore(mk(redis({ hooks: { PING: () => res({ error: 'x' }, 401) } }))), { env: { TASK_STORE: 'upstash' } }); assert.equal(bad.status, 'failed'); assert.equal(bad.health.failureClass, 'storage_auth_failed');
  const down = await describeStorage(new TaskStore(mk(redis({ hooks: { PING: () => res({ error: 'x' }, 503) } }))), { env: { TASK_STORE: 'upstash' } }); assert.equal(down.status, 'configured_unreachable');
});

test('[MOCKED] export -> restore: checksum, schema, ownership, no silent overwrite, idempotent re-run', async () => {
  const src = new TaskStore(new MemoryAdapter()); const ms = new MissionStore(src); const m = await ms.create('owner1', { title: 'Mission A', goal: 'g' }); await ms.addCheckpoint('owner1', m.id, 'cp'); await ms.create('owner2', { title: 'Other' });
  await src.claim('owner1', 'k1', 't1'); await new NotificationStore(src.a).emit('owner1', { event: 'completed', missionId: m.id, title: 'Mission A' });
  const bundle = await exportMetadata(src.a, 'owner1'); assert.equal(bundle.schemaVersion, 1); assert.ok(bundle.records.every(r => !r.value?.owner || r.value.owner === 'owner1')); const kinds = bundle.records.map(r => r.key.split(':')[0]); for (const k of ['mission', 'idem', 'notif', 'notifdedupe']) assert.ok(kinds.includes(k), k);
  assert.ok(!JSON.stringify(bundle).includes('Other'), 'other owner excluded');
  const dst = new MemoryAdapter();
  assert.equal((await validateImport(dst, 'owner2', bundle)).problems.includes('owner_mismatch'), true);
  assert.deepEqual((await importApproved(dst, 'owner1', { ...bundle, sha256: 'x'.repeat(64) })).problems, ['checksum_mismatch']); assert.equal((await dst.list('', 100)).length, 0, 'rejected import wrote nothing');
  const forged = structuredClone(bundle); forged.records.push({ key: 'mission:evil', value: { owner: 'owner2', mission: {} }, version: 1 }); forged.count++; forged.sha256 = checksumRecords(forged.records); assert.ok((await importApproved(dst, 'owner1', forged)).problems.includes('record_ownership_mismatch'));
  assert.equal((await importApproved(dst, 'owner1', bundle, { dryRun: true })).status, 'dry_run_ok'); assert.equal((await dst.list('', 100)).length, 0);
  const r1 = await importApproved(dst, 'owner1', bundle); assert.equal(r1.status, 'imported');
  assert.deepEqual(r1.excluded, [{ key: 'idem:owner1:k1', reason: 'idem_running_claim_not_restored' }], '4.2m: an ACTIVE running idempotency claim is never restored');
  assert.equal(r1.written.length, bundle.count - 1);
  const r2 = await importApproved(dst, 'owner1', bundle); assert.equal(r2.status, 'imported'); assert.equal(r2.written.length, 0); assert.equal(r2.skipped.length, bundle.count - 1);
  const mk2 = new MissionStore(new TaskStore(dst)); assert.equal((await mk2.get('owner1', m.id)).title, 'Mission A');
  await dst.compareAndSet(`mission:${m.id}`, 1, { owner: 'owner1', mission: { ...(await dst.get(`mission:${m.id}`)).value.mission, title: 'Changed locally' } });
  const r3 = await importApproved(dst, 'owner1', bundle); assert.equal(r3.status, 'conflicts_need_approval'); assert.equal((await mk2.get('owner1', m.id)).title, 'Changed locally', 'no overwrite without approval');
  const r4 = await importApproved(dst, 'owner1', bundle, { approveOverwrite: true }); assert.equal(r4.overwritten.length, 1); assert.equal((await mk2.get('owner1', m.id)).title, 'Mission A');
  assert.equal((await importApproved(dst, 'owner1', { schema: 'nope' })).status, 'rejected'); assert.equal((await importApproved(dst, 'owner1', { ...bundle, schemaVersion: 99 })).problems[0], 'unsupported_schema_version');
});

test('[MOCKED] restart recovery over a SHARED store: two independent store instances, state/ownership/checkpoints/notifications survive; duplicates do not run twice', async () => {
  const srv = redis({ pageSize: 2 }); const owner = 'a'.repeat(24);
  const s1 = new TaskStore(mk(srv)); const ms1 = new MissionStore(s1); const n1 = new NotificationStore(s1.a);
  const m = await ms1.create(owner, { title: 'Recoverable mission', goal: 'survive restart' });
  await ms1.linkRun(owner, m.id, { id: 'run-1', title: 'Run one', state: 'waiting_for_approval' });
  await ms1.addCheckpoint(owner, m.id, 'step 1 done'); await ms1.addCheckpoint(owner, m.id, 'approval requested');
  await ms1.addArtifact(owner, m.id, 'output', { name: 'release.zip', sha256: 'f'.repeat(64), bytes: 10, storage: 'artifact-store', ref: 'blob:abc' }).catch(async () => ms1.addArtifact(owner, m.id, 'output', { name: 'release.zip' }));
  await n1.emit(owner, { event: 'ready_for_approval', missionId: m.id, runId: 'run-1', title: 'Recoverable mission' });
  const c1 = await s1.claim(owner, 'step-1', 'task-1'); assert.equal(c1.claimed, true); await s1.finish(owner, 'step-1', 'done');
  // "terminate" instance 1: drop every reference; a brand-new adapter/store (fresh process) attaches to the same shared backend
  const s2 = new TaskStore(mk(srv)); const ms2 = new MissionStore(s2); const n2 = new NotificationStore(s2.a);
  const back = await ms2.get(owner, m.id); assert.equal(back.title, 'Recoverable mission'); assert.equal(back.checkpoints.length, 2); assert.equal(back.linkedRuns[0].runId, 'run-1'); assert.ok(JSON.stringify(back).includes('release.zip'), 'artifact reference preserved');
  assert.equal(await ms2.get('b'.repeat(24), m.id), null, 'ownership enforced after restart');
  assert.equal((await n2.list(owner)).notifications?.length ?? (await n2.list(owner)).length, 1);
  assert.equal((await n2.emit(owner, { event: 'ready_for_approval', missionId: m.id, runId: 'run-1', title: 'Recoverable mission' })).duplicate, true, 'no duplicate notification after restart');
  const c2 = await s2.claim(owner, 'step-1', 'task-1'); assert.equal(c2.claimed, false, 'duplicate step is not executed twice'); assert.equal(c2.record.status, 'done');
  await ms2.addCheckpoint(owner, m.id, 'resumed after restart'); assert.equal((await ms1.get(owner, m.id)).checkpoints.length, 3, 'resume is visible to every instance');
  const rec = await ms2.recover(owner); assert.ok(rec, 'recover() ran'); // never executes anything
  assert.equal((await describeStorage(s2, { env: { TASK_STORE: 'upstash' } })).status, 'durable_shared');
});

test('[MOCKED] journaled import: mid-import failure is recoverable by rollbackImport; changed records are never clobbered', async () => {
  const src = new MemoryAdapter(); const ms = new MissionStore(new TaskStore(src)); const o = 'e'.repeat(24);
  for (const t of ['A', 'B', 'C']) await ms.create(o, { title: `M-${t}` }); const bundle = await exportMetadata(src, o);
  const dst = new MemoryAdapter(); const keys = bundle.records.map(r => r.key);
  await dst.putIfAbsent(keys[0], { ...bundle.records[0].value, mission: { ...bundle.records[0].value.mission, title: 'LOCAL-ORIGINAL' } }); // an existing, different record
  let puts = 0; const flaky = new Proxy(dst, { get: (t, p) => (p === 'putIfAbsent' ? async (k, v) => { if (!k.startsWith('importjournal:') && ++puts === 2) throw Object.assign(new Error('boom'), { code: 'storage_unavailable' }); return t.putIfAbsent(k, v); } : typeof t[p] === 'function' ? t[p].bind(t) : t[p]) });
  assert.equal((await importApproved(flaky, o, bundle)).status, 'conflicts_need_approval');
  const r = await importApproved(flaky, o, bundle, { approveOverwrite: true }); assert.equal(r.status, 'partial_failure'); assert.ok(r.journalId); assert.equal(r.overwritten.length, 1); assert.equal(r.written.length, 1);
  assert.equal((await dst.get(keys[0])).value.mission.title.startsWith('M-'), true, 'overwrite had been applied before the failure');
  const rb = await rollbackImport(dst, o, r.journalId); assert.equal(rb.status, 'rolled_back'); assert.equal(rb.restored.length, 1); assert.equal(rb.removed.length, 1);
  assert.equal((await dst.get(keys[0])).value.mission.title, 'LOCAL-ORIGINAL', 'prior record restored exactly'); assert.equal(await dst.get(keys[1]), null, 'created key removed');
  const ok = await importApproved(dst, o, bundle, { approveOverwrite: true, now: 5 }); assert.equal(ok.status, 'imported'); await dst.compareAndSet(keys[1], 1, { ...bundle.records[1].value, edited: true });
  const rb2 = await rollbackImport(dst, o, ok.journalId); assert.equal(rb2.status, 'rollback_incomplete'); assert.deepEqual(rb2.changedSince, [keys[1]], 'a record edited after the import is reported, not clobbered'); assert.equal((await dst.get(keys[1])).value.edited, true);
  await assert.rejects(rollbackImport(dst, o, 'nope'), x => x.code === 'journal_not_found');
});
