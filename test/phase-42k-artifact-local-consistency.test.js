// Phase 4.2k C3 audit: LOCAL-filesystem ArtifactStore metadata<->bytes consistency (MOCKED metadata adapter, real temp filesystem).
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile, stat } from 'node:fs/promises'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { ArtifactStore } from '../api/_lib/artifact-store.js';
const O = 'a'.repeat(24), M = { id: 'm1', owner: O };
const mk = async (adapter = new MemoryAdapter()) => { const root = await mkdtemp(join(tmpdir(), 'arai-art-')); return { s: new ArtifactStore(adapter, { root }), root, adapter }; };
const bytes = (t = 'hello') => Buffer.from(t);
const files = async (s, o = O) => (await readdir(s.inside(o, 'm1', 'blobs')).catch(() => [])).sort();

test('[MOCKED] a metadata write that THROWS after the bytes were renamed leaves no orphan file and no success claim', async () => {
  const { s, adapter } = await mk(); const real = adapter.putIfAbsent.bind(adapter); adapter.putIfAbsent = async (k, v) => { if (k.startsWith('blob:')) throw Object.assign(new Error('adapter outage'), { code: 'store_unavailable' }); return real(k, v); };
  await assert.rejects(s.put(O, M, { kind: 'input', name: 'a.json', buf: bytes(), contentType: 'application/json' }), /adapter outage/);
  assert.deepEqual(await files(s), [], 'no orphan bytes');
});
test('[MOCKED] uncertain metadata outcome keeps the bytes (metadata may exist); definite absence removes them', async () => {
  const { s, adapter } = await mk(); const real = adapter.putIfAbsent.bind(adapter);
  adapter.putIfAbsent = async (k, v) => { const r = await real(k, v); if (k.startsWith('blob:')) throw Object.assign(new Error('response lost'), { code: 'store_timeout' }); return r; }; // committed, then the response was lost
  await assert.rejects(s.put(O, M, { kind: 'input', name: 'a.json', buf: bytes(), contentType: 'application/json' }), /response lost/);
  assert.equal((await files(s)).length, 1, 'metadata exists, so the bytes must be kept');
  assert.equal((await s.list(O, 'm1')).length, 1);
});
test('[MOCKED] remove() refuses (409) and keeps the bytes when the tombstone CAS loses a race', async () => {
  const { s, adapter } = await mk(); const m = await s.put(O, M, { kind: 'input', name: 'a.json', buf: bytes(), contentType: 'application/json' });
  const real = adapter.compareAndSet.bind(adapter); adapter.compareAndSet = async () => ({ ok: false });
  await assert.rejects(s.remove(O, 'm1', m.blobId), x => x.code === 'conflict' && x.status === 409);
  adapter.compareAndSet = real; assert.equal((await files(s)).length, 1, 'bytes untouched'); assert.equal((await s.read(O, 'm1', m.blobId)).buf.toString(), 'hello');
});
test('[MOCKED] duplicate upload when the bytes vanished (temp dir cleared / other instance) re-stores them instead of claiming a duplicate', async () => {
  const { s } = await mk(); const m1 = await s.put(O, M, { kind: 'input', name: 'a.json', buf: bytes(), contentType: 'application/json' });
  await rm(s.inside(O, 'm1', 'blobs', `${m1.blobId}.bin`)); await assert.rejects(s.read(O, 'm1', m1.blobId), x => x.code === 'bytes_missing');
  const m2 = await s.put(O, M, { kind: 'input', name: 'a.json', buf: bytes(), contentType: 'application/json' });
  assert.notEqual(m2.duplicate, true); assert.notEqual(m2.blobId, m1.blobId); assert.equal((await s.read(O, 'm1', m2.blobId)).buf.toString(), 'hello');
  const rows = await s.list(O, 'm1'); assert.equal(rows.length, 1, 'the stale row no longer counts toward quotas'); assert.equal(rows[0].blobId, m2.blobId);
});
test('[MOCKED] an intact duplicate is still an idempotent no-op', async () => {
  const { s } = await mk(); const m1 = await s.put(O, M, { kind: 'input', name: 'a.json', buf: bytes(), contentType: 'application/json' });
  const m2 = await s.put(O, M, { kind: 'input', name: 'a.json', buf: bytes(), contentType: 'application/json' }); assert.equal(m2.duplicate, true); assert.equal(m2.blobId, m1.blobId); assert.equal((await files(s)).length, 1);
});
test('[MOCKED] ids are validated for the metadata key itself; wrong owner gets not_found (no existence oracle); names never reach paths', async () => {
  const { s } = await mk(); const m = await s.put(O, M, { kind: 'input', name: '../../etc/passwd', buf: bytes(), contentType: 'application/json' });
  assert.equal(m.name, 'passwd'); assert.ok(!(await files(s)).some(f => f.includes('passwd')));
  await assert.rejects(s.meta(O, 'm1:b', 'x'), x => x.code === 'invalid_mission_id'); await assert.rejects(s.list(O, 'm1:b'), x => x.code === 'invalid_mission_id');
  await assert.rejects(s.read('b'.repeat(24), 'm1', m.blobId), x => x.code === 'not_found'); await assert.rejects(s.read(O, 'm1', 'nope'), x => x.code === 'not_found');
  await assert.rejects(s.put('b'.repeat(24), M, { kind: 'input', name: 'x', buf: bytes(), contentType: 'application/json' }), x => x.code === 'not_found');
  assert.equal((await s.read(O, 'm1', m.blobId)).meta.owner, O);
});
test('[MOCKED] checksum mismatch on read (bit rot / tamper on disk) is refused, never returned', async () => {
  const { s } = await mk(); const m = await s.put(O, M, { kind: 'input', name: 'a.json', buf: bytes(), contentType: 'application/json' });
  await writeFile(s.inside(O, 'm1', 'blobs', `${m.blobId}.bin`), bytes('HELLO')); await assert.rejects(s.read(O, 'm1', m.blobId), x => x.code === 'checksum_mismatch');
});
