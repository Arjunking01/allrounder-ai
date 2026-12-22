// Phase 4.2g — reconcile() pagination contract (C4). Evidence level: MOCKED (MockObjectProvider + MemoryAdapter). LIVE NOT TESTED.
// Invariant: a reconcile scan is COMPLETE or it fails loudly (object_list_incomplete / artifact_list_incomplete). It never silently truncates,
// never deletes anything based on a partial listing, and always terminates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { ArtifactStore } from '../api/_lib/artifact-store.js';
import { ObjectBackend } from '../api/_lib/artifact-backends.js';
import { MockObjectProvider } from '../test-support/mock-object-provider.js';

const O1 = 'owner-1', O2 = 'owner-2'; const M = { id: 'mission-a', owner: O1 }; const bytes = (n, fill = 7) => Buffer.alloc(n, fill);
async function rig({ provider = new MockObjectProvider({ listPageSize: 3 }), adapter = new MemoryAdapter() } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ao-')); const store = new ArtifactStore(adapter, { root, backend: new ObjectBackend(provider, { timeoutMs: 500, sleep: async () => {} }) });
  return { adapter, provider, store, prefix: store.backend.prefixFor(O1, M.id) };
}
const orphanIds = n => Array.from({ length: n }, (_, i) => `borphan${String(i).padStart(3, '0')}`);
const row = (id, o = {}) => ({ owner: O1, blobId: id, status: 'stored', size: 5, sha256: 'x', createdAt: 1, ...o });

test('[MOCKED] paged provider: every page is followed; all orphans are found and deleted (10 objects, page size 3)', async () => {
  const { provider, store, prefix } = await rig(); const ids = orphanIds(10); for (const id of ids) await provider.put(`${prefix}${id}`, bytes(5));
  const rep = await store.reconcile(O1, M.id); assert.deepEqual(rep.orphans, ids); assert.deepEqual(rep.errors, []); assert.ok(provider.calls.list >= 4, `expected >= 4 pages, got ${provider.calls.list}`);
  const del = await store.reconcile(O1, M.id, { deleteOrphans: true }); assert.deepEqual(del.deletedOrphans, ids); assert.equal(provider.keys().length, 0);
});
test('[MOCKED] exact page boundary (9 objects, page size 3) terminates and sees all 9', async () => {
  const { provider, store, prefix } = await rig(); for (const id of orphanIds(9)) await provider.put(`${prefix}${id}`, bytes(5)); assert.equal((await store.reconcile(O1, M.id)).orphans.length, 9);
});
test('[MOCKED] other owner/mission objects are never listed into the result across pages', async () => {
  const { provider, store, prefix } = await rig(); await provider.put(`${prefix}borphan001`, bytes(5)); for (const id of orphanIds(7)) await provider.put(`${store.backend.prefixFor(O2, M.id)}${id}`, bytes(5)); await provider.put(`${store.backend.prefixFor(O1, 'mission-b')}borphan001`, bytes(5));
  const rep = await store.reconcile(O1, M.id, { deleteOrphans: true }); assert.deepEqual(rep.deletedOrphans, ['borphan001']); assert.equal(provider.keys().length, 8, 'only the one orphan under this owner+mission was deleted');
});
test('[MOCKED] stalled cursor (provider returns the same cursor forever): refused, terminates, deletes NOTHING even with deleteOrphans', async () => {
  const { provider, store, prefix } = await rig(); for (const id of orphanIds(8)) await provider.put(`${prefix}${id}`, bytes(5));
  let calls = 0; provider.list = async prefix2 => { calls++; return { items: [{ key: `${prefix2}borphan000`, size: 5 }], cursor: 'same' }; };
  const rep = await store.reconcile(O1, M.id, { deleteOrphans: true }); assert.deepEqual(rep.errors, [{ blobId: null, code: 'object_list_incomplete' }]); assert.deepEqual(rep.deletedOrphans, []); assert.equal(provider.keys().length, 8); assert.ok(calls <= 3, `must stop quickly, made ${calls} calls`);
});
test('[MOCKED] cursor cycle A -> B -> A is refused', async () => {
  const { provider, store, prefix } = await rig(); const cur = ['A', 'B', 'A', 'B']; let i = 0; provider.list = async p => ({ items: [{ key: `${p}borphan00${i}`, size: 5 }], cursor: cur[i++] });
  const rep = await store.reconcile(O1, M.id, { deleteOrphans: true }); assert.equal(rep.errors[0].code, 'object_list_incomplete'); assert.ok(i <= 4); assert.deepEqual(rep.deletedOrphans, []);
});
test('[MOCKED] endless fresh cursors hit the page cap and are refused instead of truncated', async () => {
  const { provider, store } = await rig(); let n = 0; provider.list = async p => ({ items: [{ key: `${p}borphan${String(n).padStart(6, '0')}`, size: 1 }], cursor: `c${++n}` });
  await assert.rejects(store.backend.listAll(store.backend.prefixFor(O1, M.id), { maxPages: 5 }), x => x.code === 'object_list_incomplete'); assert.equal(n, 5);
});
test('[MOCKED] object cap is refused instead of truncated', async () => {
  const { provider, store, prefix } = await rig(); for (const id of orphanIds(10)) await provider.put(`${prefix}${id}`, bytes(5));
  await assert.rejects(store.backend.listAll(prefix, { maxObjects: 4 }), x => x.code === 'object_list_incomplete');
});
test('[MOCKED] duplicate keys across pages are tolerated and reported once', async () => {
  const { provider, store, prefix } = await rig(); for (const id of orphanIds(4)) await provider.put(`${prefix}${id}`, bytes(5)); const real = provider.list.bind(provider); let first = true;
  provider.list = async (p, o) => { const r = await real(p, o); if (!first) r.items.unshift({ key: `${p}borphan000`, size: 5 }); first = false; return r; };
  assert.deepEqual((await store.reconcile(O1, M.id)).orphans, orphanIds(4));
});
test('[MOCKED] key outside the requested prefix, or a malformed page, is refused', async () => {
  const { provider, store } = await rig(); provider.list = async () => ({ items: [{ key: 'someone-else/mission-a/b1', size: 1 }], cursor: null });
  assert.equal((await store.reconcile(O1, M.id, { deleteOrphans: true })).errors[0].code, 'object_list_incomplete');
  provider.list = async () => ({ nope: true }); assert.equal((await store.reconcile(O1, M.id)).errors[0].code, 'object_list_incomplete');
});
test('[MOCKED] a failing page (timeout on page 2) is all-or-nothing: error reported, no partial orphan list acted on', async () => {
  const { provider, store, prefix } = await rig(); for (const id of orphanIds(8)) await provider.put(`${prefix}${id}`, bytes(5)); const real = provider.list.bind(provider); let n = 0;
  provider.list = async (p, o) => { if (++n >= 2) throw Object.assign(new Error('x'), { code: 'object_unavailable' }); return real(p, o); };
  const rep = await store.reconcile(O1, M.id, { deleteOrphans: true }); assert.equal(rep.errors[0].code, 'object_unavailable'); assert.deepEqual(rep.orphans, []); assert.deepEqual(rep.deletedOrphans, []); assert.equal(provider.keys().length, 8);
});
test('[MOCKED] concurrent upload appears between pages (row is written BEFORE bytes): never classified as an orphan, never deleted', async () => {
  const { adapter, provider, store, prefix } = await rig(); for (const id of orphanIds(6)) await provider.put(`${prefix}${id}`, bytes(5)); const real = provider.list.bind(provider); let n = 0;
  provider.list = async (p, o) => { if (++n === 2) { await adapter.putIfAbsent(`blob:${M.id}:bzzlive`, row('bzzlive', { status: 'uploading', createdAt: Date.now() })); await provider.put(`${prefix}bzzlive`, bytes(5)); } return real(p, o); };
  const rep = await store.reconcile(O1, M.id, { deleteOrphans: true }); assert.ok(!rep.orphans.includes('bzzlive') && !rep.deletedOrphans.includes('bzzlive')); assert.ok(provider.has(`${prefix}bzzlive`), 'the in-flight upload survives'); assert.equal(rep.deletedOrphans.length, 6);
});
test('[MOCKED] concurrent delete of a listed object is idempotent (no error, no duplicate effect)', async () => {
  const { provider, store, prefix } = await rig(); for (const id of orphanIds(6)) await provider.put(`${prefix}${id}`, bytes(5)); const real = provider.list.bind(provider); let n = 0;
  provider.list = async (p, o) => { const r = await real(p, o); if (++n === 2) await provider.delete(`${prefix}borphan000`); return r; };
  const rep = await store.reconcile(O1, M.id, { deleteOrphans: true }); assert.deepEqual(rep.errors, []); assert.equal(provider.keys().length, 0);
});
test('[MOCKED] legacy providers (plain array = complete listing) keep working unchanged', async () => {
  const { provider, store, prefix } = await rig({ provider: new MockObjectProvider() }); for (const id of orphanIds(7)) await provider.put(`${prefix}${id}`, bytes(5)); assert.equal((await store.reconcile(O1, M.id)).orphans.length, 7); assert.equal(provider.calls.list, 1);
});

// ---------------- metadata (KV) scan ----------------
async function seedRows(adapter, nTombstones, live) {
  for (let i = 0; i < nTombstones; i++) await adapter.putIfAbsent(`blob:${M.id}:a${String(i).padStart(5, '0')}`, row(`a${String(i).padStart(5, '0')}`, { status: 'deleted', objectDeleted: true }));
  for (const l of live) await adapter.putIfAbsent(`blob:${M.id}:${l.id}`, row(l.id, l.o || {}));
}
test('[MOCKED] metadata scan: live rows beyond the first 500 are counted by usage() (previously invisible to the file/byte limits)', async () => {
  const { adapter, store } = await rig(); await seedRows(adapter, 620, [{ id: 'zlive1' }, { id: 'zlive2' }, { id: 'zlive3' }]);
  const u = await store.usage(O1, M.id); assert.equal(u.count, 3); assert.equal(u.bytes, 15);
});
test('[MOCKED] metadata scan: stale uploading rows beyond the first 500 are reconciled (previously skipped)', async () => {
  const { adapter, provider, store } = await rig(); await seedRows(adapter, 620, [{ id: 'zstale1', o: { status: 'uploading', createdAt: 1 } }, { id: 'zstale2', o: { status: 'uploading', createdAt: 1 } }]);
  const rep = await store.reconcile(O1, M.id, { staleMs: 0 }); assert.deepEqual(rep.failedUploads.sort(), ['zstale1', 'zstale2']); assert.equal(provider.keys().length, 0);
});
test('[MOCKED] metadata scan: a store that caps the page size below the request (maxListLimit=100) is still scanned completely', async () => {
  const adapter = new MemoryAdapter(); adapter.maxListLimit = 100; const { store } = await rig({ adapter }); await seedRows(adapter, 350, [{ id: 'zlive1' }]); assert.equal((await store.usage(O1, M.id)).count, 1);
});
test('[MOCKED] metadata scan: a store that ignores the cursor is refused (artifact_list_incomplete), never truncated', async () => {
  const adapter = new MemoryAdapter(); const real = adapter.list.bind(adapter); const { store } = await rig({ adapter }); await seedRows(adapter, 620, [{ id: 'zlive1' }]);
  adapter.list = (p, limit) => real(p, limit); // drops { after }: returns page 1 forever
  await assert.rejects(store.usage(O1, M.id), x => x.code === 'artifact_list_incomplete'); const rep = await store.reconcile(O1, M.id).catch(x => x); assert.equal(rep.code, 'artifact_list_incomplete');
});
test('[MOCKED] metadata scan: other owner\'s rows in the same mission prefix are never counted or reconciled', async () => {
  const { adapter, store } = await rig(); await seedRows(adapter, 0, [{ id: 'zmine' }, { id: 'ztheirs', o: { owner: O2 } }]); assert.equal((await store.usage(O1, M.id)).count, 1);
});
