// Phase 4.2e — ArtifactStore object-backend CONTRACT + FAULT suite. Evidence level: MOCKED (MockObjectProvider). LIVE NOT TESTED: no real provider adapter ships.
// A future real adapter (Vercel Blob / R2 / Supabase) must pass the same behaviors via ObjectBackend before it may be called durable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { ArtifactStore } from '../api/_lib/artifact-store.js';
import { ObjectBackend, artifactBackendFromEnv, sha256Hex } from '../api/_lib/artifact-backends.js';
import { MockObjectProvider } from '../test-support/mock-object-provider.js';
import { classifyHttp } from '../api/_lib/turso-adapter.js';

const O1 = 'owner-1', O2 = 'owner-2'; const M = { id: 'mission-a', owner: O1 }; const bytes = (n, fill = 7) => Buffer.alloc(n, fill);
async function rig({ provider = new MockObjectProvider(), limits, timeoutMs = 500 } = {}) {
  const adapter = new MemoryAdapter(); const root = await mkdtemp(join(tmpdir(), 'ao-')); const mk = () => new ArtifactStore(adapter, { root, limits, backend: new ObjectBackend(provider, { timeoutMs, sleep: async () => {} }) });
  return { adapter, provider, store: mk(), mk };
}
const put = (st, o = {}) => st.put(O1, M, { kind: 'input', name: 'proj.zip', buf: bytes(64), contentType: 'application/zip', ...o });

// ---------------- basic contract ----------------
test('[MOCKED] round trip: metadata in the KV adapter (no bytes), bytes in the provider under an opaque owner-scoped key; status truthful', async () => {
  const { adapter, provider, store } = await rig(); const meta = await put(store); assert.equal(meta.status, 'stored'); assert.equal(meta.storage, 'mock-object-store'); assert.equal(meta.globallyDurable, false);
  const r = await store.read(O1, M.id, meta.blobId); assert.ok(r.buf.equals(bytes(64))); assert.equal(r.meta.sha256, sha256Hex(bytes(64)));
  const [k] = provider.keys(); assert.match(k, /^[0-9a-f]{32}\/mission-a\/b[a-z0-9]+$/); assert.ok(!k.includes('proj') && !k.includes(O1), 'no user-supplied name or raw owner id in the object key');
  const rows = await adapter.list('blob:', 100); assert.ok(JSON.stringify(rows).length < 1500 && !JSON.stringify(rows).includes(bytes(64).toString('base64')), 'bytes never enter the metadata store');
  const rep = store.storageReport(); assert.equal(rep.scope, 'object-storage'); assert.equal(rep.globallyDurable, false); assert.equal(rep.verifiedLive, false); assert.match(rep.note, /test\/mock/);
});
test('[MOCKED] explicit local-only mode stays labelled local and never globally durable', async () => {
  const st = new ArtifactStore(new MemoryAdapter(), { root: await mkdtemp(join(tmpdir(), 'ao-')) }); const r = st.storageReport(); assert.equal(r.kind, 'local-filesystem'); assert.equal(r.globallyDurable, false); assert.equal(r.scope, 'this-host-only');
});
test('[MOCKED] ARTIFACT_BACKEND=object without an adapter FAILS CLOSED (no silent local fallback); local/unset => null; unknown => error', () => {
  assert.equal(artifactBackendFromEnv({}), null); assert.equal(artifactBackendFromEnv({ ARTIFACT_BACKEND: 'local' }), null);
  assert.throws(() => artifactBackendFromEnv({ ARTIFACT_BACKEND: 'object' }), x => x.code === 'artifact_backend_unavailable' && x.status === 503 && /NOT stored locally/.test(x.message));
  assert.throws(() => artifactBackendFromEnv({ ARTIFACT_BACKEND: 'weird' }), x => x.code === 'artifact_backend_unavailable');
});
test('[MOCKED] expected-checksum mismatch is rejected before any provider call; matching checksum is accepted', async () => {
  const { provider, store } = await rig(); await assert.rejects(put(store, { expectedSha256: 'f'.repeat(64) }), x => x.code === 'checksum_mismatch'); assert.equal(provider.calls.put, 0);
  assert.equal((await put(store, { expectedSha256: sha256Hex(bytes(64)) })).status, 'stored');
});
test('[MOCKED] duplicate upload is an idempotent no-op (one object, one put call)', async () => {
  const { provider, store } = await rig(); const a = await put(store); const b = await put(store); assert.equal(b.duplicate, true); assert.equal(b.blobId, a.blobId); assert.equal(provider.keys().length, 1); assert.equal(provider.calls.put, 1);
});
test('[MOCKED] concurrent identical uploads converge on ONE blob and ONE object', async () => {
  const { provider, store } = await rig(); const rs = await Promise.allSettled(Array.from({ length: 6 }, () => put(store)));
  const ok = rs.filter(x => x.status === 'fulfilled').map(x => x.value); assert.ok(ok.length >= 1); assert.equal(new Set(ok.map(x => x.blobId)).size, 1, 'every caller got the same winner');
  assert.equal(provider.keys().length, 1); assert.equal((await store.list(O1, M.id)).length, 1); for (const x of rs.filter(y => y.status === 'rejected')) assert.equal(x.reason.code, 'conflict');
});
test('[MOCKED] cross-tenant isolation: other owner cannot read, remove, list or upload into the mission; keys differ per owner', async () => {
  const { provider, store } = await rig(); const m = await put(store);
  await assert.rejects(store.read(O2, M.id, m.blobId), x => x.code === 'not_found'); assert.equal(await store.remove(O2, M.id, m.blobId), false); assert.deepEqual(await store.list(O2, M.id), []);
  await assert.rejects(store.put(O2, M, { kind: 'input', name: 'x.zip', buf: bytes(8) }), x => x.code === 'not_found'); assert.equal(provider.keys().length, 1);
  assert.notEqual(store.backend.keyFor(O1, 'm', 'b1'), store.backend.keyFor(O2, 'm', 'b1')); assert.ok((await store.read(O1, M.id, m.blobId)).buf.length);
});
test('[MOCKED] size and content-type rejection happen before any provider call; provider-side size limit is classified and not retried', async () => {
  const { provider, store } = await rig({ limits: { maxFileBytes: 100 } }); await assert.rejects(put(store, { buf: bytes(101) }), x => x.code === 'file_quota' && x.status === 413);
  await assert.rejects(put(store, { contentType: 'text/html' }), x => x.code === 'unsupported_content_type' && x.status === 415); await assert.rejects(put(store, { buf: Buffer.alloc(0) }), x => x.code === 'empty_artifact'); assert.equal(provider.calls.put, 0);
  const small = await rig({ provider: new MockObjectProvider({ maxObjectBytes: 10 }) }); await assert.rejects(put(small.store), x => x.code === 'object_too_large' && x.status === 413); assert.equal(small.provider.calls.put, 1); assert.equal((await small.store.list(O1, M.id)).length, 0, 'failed uploads are not listed or counted');
});
test('[MOCKED] delete + cleanupMission remove objects and are idempotent; restart (new store instance) still reads', async () => {
  const { provider, store, mk } = await rig(); const a = await put(store); const b = await put(store, { name: 'other.zip' });
  assert.ok((await mk().read(O1, M.id, a.blobId)).buf.length, 'new instance over the same adapter+provider reads the blob'); assert.equal(await store.remove(O1, M.id, a.blobId), true); await assert.rejects(store.read(O1, M.id, a.blobId), x => x.code === 'not_found'); assert.equal(provider.keys().length, 1);
  const c = await store.cleanupMission(O1, M.id); assert.deepEqual(c, { removedBlobs: 1, pendingObjectDeletes: 0 }); assert.equal(provider.keys().length, 0); assert.equal((await store.cleanupMission(O1, M.id)).removedBlobs, 0); assert.equal(await store.remove(O1, M.id, b.blobId), false);
});
test('[MOCKED] private by default: the store exposes no public/signed URL API (signed URLs are NOT implemented)', async () => {
  const { store } = await rig(); for (const n of ['url', 'publicUrl', 'signedUrl', 'getUrl', 'presign']) assert.equal(typeof store[n], 'undefined'); assert.equal(typeof store.backend.url, 'undefined');
});

// ---------------- fault contract ----------------
test('[MOCKED] ambiguous write (timeout, never resolves): flagged uncertain, NOT retried, row stays uploading; reconcile settles it as never-landed', async () => {
  const { provider, store } = await rig({ timeoutMs: 40 }); provider.inject('put', 'x', { hang: true });
  await assert.rejects(put(store), x => x.code === 'object_timeout' && x.outcomeUncertain === true && x.uncertain === true); assert.equal(provider.calls.put, 1, 'a write is never blindly retried');
  const [row] = await store.list(O1, M.id); assert.equal(row.status, 'uploading'); await assert.rejects(store.read(O1, M.id, row.blobId), x => x.code === 'artifact_not_ready');
  const rep = await store.reconcile(O1, M.id, { staleMs: 0 }); assert.deepEqual(rep.failedUploads, [row.blobId]); assert.equal((await store.list(O1, M.id)).length, 0);
});
test('[MOCKED] lost response after a successful write: reconcile verifies the stored bytes by checksum and finalizes (no duplicate, no replay)', async () => {
  const { provider, store } = await rig(); provider.inject('put', 'object_unavailable', { applyThenFail: true }); await assert.rejects(put(store), x => x.outcomeUncertain === true);
  assert.equal(provider.keys().length, 1); const fresh = await store.reconcile(O1, M.id, { staleMs: 10 * 60_000 }); assert.deepEqual(fresh.finalizedUploads, [], 'a fresh upload may still be in flight: not touched');
  const rep = await store.reconcile(O1, M.id, { staleMs: 0 }); assert.equal(rep.finalizedUploads.length, 1); const [row] = await store.list(O1, M.id); assert.equal(row.status, 'stored'); assert.ok((await store.read(O1, M.id, row.blobId)).buf.equals(bytes(64))); assert.equal(provider.calls.put, 1);
});
test('[MOCKED] partial upload (half the bytes stored, then failure): reconcile detects the size mismatch, deletes the partial object, marks failed; nothing orphaned', async () => {
  const { provider, store } = await rig(); provider.inject('put', 'object_unavailable', { partial: true }); await assert.rejects(put(store), x => x.outcomeUncertain === true);
  assert.equal(provider.used(), 32); const rep = await store.reconcile(O1, M.id, { staleMs: 0 }); assert.equal(rep.failedUploads.length, 1); assert.equal(provider.keys().length, 0); assert.equal((await store.list(O1, M.id)).length, 0);
});
test('[MOCKED] provider silently stores fewer bytes but reports success: size verification rejects, deletes the object, marks failed', async () => {
  const { provider, store } = await rig(); provider.inject('put', 'x', { shortStore: true });
  await assert.rejects(put(store), x => x.code === 'upload_verify_failed' && x.status === 502); assert.equal(provider.keys().length, 0); assert.equal((await store.list(O1, M.id)).length, 0);
});
test('[MOCKED] provider quota exhaustion: classified (503), no retry, row failed with its class, existing artifacts still readable, uploads work again after recovery', async () => {
  const { provider, store } = await rig({ provider: new MockObjectProvider({ quotaBytes: 100 }) }); const keep = await put(store);
  await assert.rejects(put(store, { name: 'big.zip', buf: bytes(64, 9) }), x => x.code === 'object_quota_exhausted' && x.status === 503 && !x.outcomeUncertain); assert.equal(provider.calls.put, 2, 'one attempt only');
  assert.ok((await store.read(O1, M.id, keep.blobId)).buf.length); provider.quotaBytes = 1000; assert.equal((await put(store, { name: 'big.zip', buf: bytes(64, 9) })).status, 'stored', 'retry after recovery takes over the failed marker');
});
test('[MOCKED] reads: bounded retry on transient classes only; auth failure and quota are never retried; rate limit is not quota', async () => {
  const { provider, store } = await rig(); const m = await put(store);
  provider.inject('get', 'object_unavailable', { times: 2 }); assert.ok((await store.read(O1, M.id, m.blobId)).buf.length); assert.equal(provider.calls.get, 3);
  provider.calls.get = 0; provider.inject('get', 'object_timeout', { times: 5 }); await assert.rejects(store.read(O1, M.id, m.blobId), x => x.code === 'object_timeout' && x.status === 504); assert.equal(provider.calls.get, 3, '1 try + 2 retries'); provider.faults.length = 0;
  provider.calls.get = 0; provider.inject('get', 'object_auth_failed'); await assert.rejects(store.read(O1, M.id, m.blobId), x => x.code === 'object_auth_failed'); assert.equal(provider.calls.get, 1);
  provider.faults.length = 0; provider.inject('get', 'object_rate_limited', { times: 9 }); await assert.rejects(store.read(O1, M.id, m.blobId), x => x.code === 'object_rate_limited' && x.status === 429 && !/quota exhausted\./.test(x.message.replace('not a quota exhaustion', '')));
  provider.faults.length = 0; provider.inject('get', 'weird-unknown-code'); provider.faults[0].times = 9; await assert.rejects(store.read(O1, M.id, m.blobId), x => x.code === 'object_unavailable', 'unknown provider errors are normalised and never echo provider text');
});
test('[MOCKED] corrupt and truncated stored bytes are detected and never returned', async () => {
  const { provider, store } = await rig(); const m = await put(store); const [k] = provider.keys();
  provider.tamper(k, b => { b[3] ^= 0xff; return b; }); await assert.rejects(store.read(O1, M.id, m.blobId), x => x.code === 'checksum_mismatch' && /fail checksum/.test(x.message));
  provider.tamper(k, b => b.subarray(0, 10)); await assert.rejects(store.read(O1, M.id, m.blobId), x => x.code === 'checksum_mismatch' && /truncated/.test(x.message));
});
test('[MOCKED] metadata exists but the object is gone: read says bytes_missing (410) and reconcile(checkExisting) reports it without mutating', async () => {
  const { provider, store } = await rig(); const m = await put(store); await provider.delete(provider.keys()[0]);
  await assert.rejects(store.read(O1, M.id, m.blobId), x => x.code === 'bytes_missing' && x.status === 410 && /missing from object storage/.test(x.message)); const rep = await store.reconcile(O1, M.id, { checkExisting: true }); assert.deepEqual(rep.missingObjects, [m.blobId]); assert.equal((await store.meta(O1, M.id, m.blobId)).status, 'stored');
});
test('[MOCKED] object exists but metadata does not (orphan): reported; deleted only when explicitly requested; fresh in-flight uploads are never treated as orphans', async () => {
  const { provider, store } = await rig(); const prefix = store.backend.prefixFor(O1, M.id); await provider.put(`${prefix}borphan1`, bytes(5)); await provider.put(`${store.backend.prefixFor(O2, M.id)}borphan2`, bytes(5));
  const rep = await store.reconcile(O1, M.id); assert.deepEqual(rep.orphans, ['borphan1']); assert.equal(provider.keys().length, 2); const del = await store.reconcile(O1, M.id, { deleteOrphans: true }); assert.deepEqual(del.deletedOrphans, ['borphan1']); assert.equal(provider.keys().length, 1, "another owner's object is never touched");
});
test('[MOCKED] crash after the object write but before the metadata flip: a new instance reconciles it to stored (metadata-first ordering)', async () => {
  const { provider, store, mk } = await rig(); store.hooks.afterObjectPut = async () => { throw Object.assign(new Error('simulated process death'), { simulatedCrash: true }); };
  await assert.rejects(put(store), x => x.simulatedCrash); const [row] = await mk().list(O1, M.id); assert.equal(row.status, 'uploading'); const rep = await mk().reconcile(O1, M.id, { staleMs: 0 }); assert.equal(rep.finalizedUploads.length, 1); assert.equal(provider.keys().length, 1);
});
test('[MOCKED] delete failure is visible and retried: remove succeeds locally, object delete pends, cleanup reports it, reconcile finishes it', async () => {
  const { provider, store } = await rig(); const m = await put(store); provider.inject('delete', 'object_unavailable', { times: 1 });
  assert.equal(await store.remove(O1, M.id, m.blobId), true); assert.equal(provider.keys().length, 1); const c = await store.cleanupMission(O1, M.id); assert.equal(c.pendingObjectDeletes, 1);
  const rep = await store.reconcile(O1, M.id); assert.deepEqual(rep.deletedObjects, [m.blobId]); assert.equal(provider.keys().length, 0); assert.equal((await store.reconcile(O1, M.id)).deletedObjects.length, 0, 'idempotent');
});
test('[MOCKED] full provider outage: classified 503, no partial state is claimed as stored', async () => {
  const { provider, store } = await rig(); provider.inject('put', 'object_unavailable', { times: 3 }); await assert.rejects(put(store), x => x.code === 'object_unavailable' && x.status === 503 && x.uncertain === true);
  const [row] = await store.list(O1, M.id); assert.equal(row.status, 'uploading'); assert.ok(!(await store.list(O1, M.id)).some(r => r.status === 'stored'));
});

// ---------------- Turso classification pinned to the OFFICIAL wording (PROVISIONAL: data-plane response shape is not documented) ----------------
test('[MOCKED][PROVISIONAL] Turso: an error CODE of BLOCKED (official billing-details wording) is quota exhaustion; plain 429 is only a rate limit; 5xx is unavailable', () => {
  assert.equal(classifyHttp(429, JSON.stringify({ error: { code: 'BLOCKED', message: 'x' } })), 'storage_quota_exhausted'); assert.equal(classifyHttp(400, 'BLOCKED'), 'storage_quota_exhausted');
  assert.equal(classifyHttp(429, ''), 'storage_rate_limited'); assert.equal(classifyHttp(503, 'BLOCKED'), 'storage_unavailable', 'a 5xx is never concluded to be quota from wording'); assert.equal(classifyHttp(401, 'BLOCKED'), 'storage_auth_failed');
});
