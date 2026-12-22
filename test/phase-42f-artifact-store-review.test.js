// Phase 4.2f — focused review of the ArtifactStore object contract: race/ordering gaps found by reading api/_lib/artifact-store.js + artifact-backends.js.
// Evidence level: MOCKED (MockObjectProvider + MemoryAdapter). There is still NO real provider adapter; none of this proves live-provider behaviour or global durability.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryAdapter, TaskStore, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { ArtifactStore } from '../api/_lib/artifact-store.js';
import { setArtifactStoreForTests } from '../api/_lib/artifact-runtime.js';
import { ObjectBackend, sha256Hex } from '../api/_lib/artifact-backends.js';
import { MockObjectProvider } from '../test-support/mock-object-provider.js';
import { setSession, getSessionId } from '../api/_lib/auth.js';
import missionsRoute from '../api/missions.js';
import { makeZip } from './zip-fixture.js';

process.env.SESSION_SECRET = 'artifact-review-secret';
const O1 = 'owner-1', O2 = 'owner-2'; const M = { id: 'mission-a', owner: O1 }; const bytes = (n, fill = 7) => Buffer.alloc(n, fill);
async function rig({ provider = new MockObjectProvider(), timeoutMs = 300 } = {}) {
  const adapter = new MemoryAdapter(); const root = await mkdtemp(join(tmpdir(), 'ar-')); const mk = () => new ArtifactStore(adapter, { root, backend: new ObjectBackend(provider, { timeoutMs, sleep: async () => {} }) });
  return { adapter, provider, store: mk(), mk, root };
}
const put = (st, o = {}) => st.put(O1, M, { kind: 'input', name: 'proj.zip', buf: bytes(64), contentType: 'application/zip', ...o });
const rowOf = async (adapter, blobId, mid = M.id) => (await adapter.get(`blob:${mid}:${blobId}`))?.value;

test('[MOCKED] delete DURING an in-flight upload whose object delete fails: the upload must not resurrect the deleted artifact as "stored"', async () => {
  const { adapter, provider, store } = await rig(); let id;
  store.hooks.afterObjectPut = async () => { id = (await store.list(O1, M.id))[0].blobId; provider.inject('delete', 'object_unavailable'); assert.equal(await store.remove(O1, M.id, id), true); }; // user deletes while the upload is between "bytes landed" and "marked stored"
  const r = await put(store).then(v => ({ ok: v }), x => ({ err: x })); const row = await rowOf(adapter, id);
  assert.notEqual(row.status, 'stored', `deleted artifact came back as stored (${JSON.stringify(r.ok?.status)})`); assert.equal(await store.meta(O1, M.id, id), null, 'a deleted artifact is not visible'); assert.ok(r.err, 'the upload reports that it did not complete');
  await assert.rejects(store.read(O1, M.id, id), x => x.code === 'not_found'); const rep = await store.reconcile(O1, M.id, { deleteOrphans: true }); assert.deepEqual(provider.keys(), [], `no bytes left behind (reconcile: ${JSON.stringify(rep)})`);
});

test('[MOCKED] delete during an in-flight upload where the object delete SUCCEEDS: row never ends as stored; nothing is left behind', async () => {
  const { adapter, provider, store } = await rig(); let id;
  store.hooks.afterObjectPut = async () => { id = (await store.list(O1, M.id))[0].blobId; await store.remove(O1, M.id, id); };
  const r = await put(store).then(v => ({ ok: v }), x => ({ err: x })); const row = await rowOf(adapter, id); assert.notEqual(row.status, 'stored'); assert.ok(r.err); assert.equal(await store.meta(O1, M.id, id), null);
  await store.reconcile(O1, M.id, { deleteOrphans: true }); assert.deepEqual(provider.keys(), []);
});

test('[MOCKED] reconcile(deleteOrphans) racing a NEW upload: an object whose metadata row appeared after the first snapshot is NOT an orphan and is not deleted', async () => {
  const { adapter, provider, store } = await rig(); const id = 'braceupload1'; const data = bytes(5); const objKey = store.backend.keyFor(O1, M.id, id);
  const origList = store.backend.list.bind(store.backend);
  store.backend.list = async prefix => { // a concurrent upload runs: its metadata row is written FIRST (by design), then its object lands, all after reconcile took its metadata snapshot
    await adapter.putIfAbsent(`blob:${M.id}:${id}`, { blobId: id, owner: O1, missionId: M.id, kind: 'input', name: 'n.zip', status: 'uploading', size: 5, sha256: sha256Hex(data), createdAt: Date.now(), version: 1 }); await provider.put(objKey, data); return origList(prefix);
  };
  const rep = await store.reconcile(O1, M.id, { deleteOrphans: true }); assert.ok(provider.has(objKey), 'the in-flight upload\'s bytes were not deleted'); assert.deepEqual(rep.deletedOrphans, []); assert.ok(!rep.orphans.includes(id));
});

test('[MOCKED] markProcessed refuses rows that are not stored (uploading/failed/deleted): no false "processed" on unverified bytes', async () => {
  const { provider, store, mk } = await rig(); store.hooks.afterObjectPut = async () => { throw Object.assign(new Error('simulated process death'), { simulatedCrash: true }); };
  await assert.rejects(put(store), x => x.simulatedCrash); const [row] = await mk().list(O1, M.id); assert.equal(row.status, 'uploading');
  await assert.rejects(mk().markProcessed(O1, M.id, row.blobId), x => x.code === 'artifact_not_ready'); assert.equal((await mk().list(O1, M.id))[0].status, 'uploading'); void provider;
  const ok = await put(mk(), { name: 'other.zip' }); assert.equal(await mk().markProcessed(O1, M.id, ok.blobId), true);
});

test('[MOCKED] object keys cannot be steered out of the owner/mission namespace; invalid ids fail before any provider call', async () => {
  const { provider, store } = await rig(); const b = store.backend;
  for (const bad of ['../mission-b', 'a/b', '', 'x'.repeat(65), 'a b', null, undefined]) { assert.throws(() => b.keyFor(O1, bad, 'b1'), x => x.code === 'invalid_object_key', String(bad)); assert.throws(() => b.keyFor(O1, 'm1', bad), x => x.code === 'invalid_object_key'); }
  assert.throws(() => b.prefixFor(O1, '../x'), x => x.code === 'invalid_object_key'); assert.match(b.keyFor(O1, 'mission-a', 'b1'), /^[0-9a-f]{32}\/mission-a\/b1$/);
  await assert.rejects(store.read(O1, '../mission-b', 'b1')); assert.equal(provider.calls.get + provider.calls.head + provider.calls.put + provider.calls.delete + provider.calls.list, 0);
  assert.notEqual(b.keyFor(O1, 'mission-a', 'b1'), b.keyFor(O2, 'mission-a', 'b1'));
});

test('[MOCKED] a concurrent duplicate that finds the winner still UPLOADING gets an explicit in-progress marker, never a stored claim', async () => {
  const { provider, store } = await rig(); provider.inject('put', 'object_timeout', { hang: true }); const first = await put(store).then(() => null, x => x); assert.equal(first.uncertain, true);
  const second = await put(store); assert.equal(second.duplicate, true); assert.equal(second.inProgress, true); assert.equal(second.status, 'uploading', 'not stored'); assert.equal(provider.keys().length, 0);
  await assert.rejects(store.read(O1, M.id, second.blobId), x => x.code === 'artifact_not_ready');
});

// ---- route-level: callers must not record "stored"/"verified" for an artifact that is still uploading ----
const login = () => { const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r); return r.headers['Set-Cookie'].split(';')[0]; };
const mkRes = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader() {} });
const call = async (cookie, body) => { const r = mkRes(); await missionsRoute(Object.assign(new EventEmitter(), { method: 'POST', body, query: {}, headers: { cookie } }), r); return r; };
test('[MOCKED] store_input route: when an identical earlier upload is still unconfirmed, the mission is NOT told the artifact is stored (409 upload_in_progress)', async () => {
  const { adapter, provider, root } = await rig(); const backend = new ObjectBackend(provider, { timeoutMs: 300, sleep: async () => {} }); const store = new ArtifactStore(adapter, { root, backend });
  const ts = new TaskStore(adapter); setTaskStoreForTests(ts); setArtifactStoreForTests(store); const cookie = login(); const owner = getSessionId({ headers: { cookie } }); const ms = new MissionStore(ts); const m = await ms.create(owner, { title: 't' });
  const zip = makeZip([{ name: 'package.json', data: '{"name":"x"}' }]); provider.inject('put', 'object_timeout', { hang: true }); const first = await store.put(owner, m, { kind: 'input', name: 'p.zip', buf: zip }).then(() => null, x => x); assert.equal(first.uncertain, true);
  const r = await call(cookie, { action: 'store_input', id: m.id, name: 'p.zip', contentBase64: zip.toString('base64') }); assert.equal(r.statusCode, 409, JSON.stringify(r.data)); assert.equal(r.data.code, 'upload_in_progress');
  assert.equal((await ms.get(owner, m.id)).artifacts?.filter?.(a => a.status === 'stored').length ?? 0, 0, 'no stored claim was written to the mission');
});
