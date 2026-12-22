// Phase 4.2l C3: quota / duplicate decisions are a per-mission critical section (MOCKED object provider + real local filesystem in a temp dir).
// Reproduced before the fix: 6 concurrent uploads of 40 B against a 100 B limit stored 240 B; 6 against a 2-file limit stored 6; 6 identical uploads stored 6 rows.
// Scope: ONE server process. Cross-instance overshoot (two instances sharing a metadata store) is NOT closed here and is documented.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtemp, readdir } from 'node:fs/promises'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { MemoryAdapter } from '../api/_lib/task-store.js'; import { ArtifactStore } from '../api/_lib/artifact-store.js'; import { ObjectBackend } from '../api/_lib/artifact-backends.js'; import { MockObjectProvider } from '../test-support/mock-object-provider.js';
const O = 'e'.repeat(24); const mission = { id: 'm1', owner: O };
const local = async limits => new ArtifactStore(new MemoryAdapter(), { root: await mkdtemp(join(tmpdir(), 'art-')), limits });
const objectMode = async limits => { const provider = new MockObjectProvider(); return { provider, st: new ArtifactStore(new MemoryAdapter(), { root: await mkdtemp(join(tmpdir(), 'art-')), limits, backend: new ObjectBackend(provider, { timeoutMs: 500, sleep: async () => {} }) }) }; };
const put = (st, i, size = 40, name = `f${i}.zip`) => st.put(O, mission, { kind: 'input', name, buf: Buffer.alloc(size, i + 1) });
const ok = rs => rs.filter(r => r.status === 'fulfilled'); const codes = rs => rs.filter(r => r.status === 'rejected').map(r => r.reason.code);
for (const mode of ['local', 'object']) {
  const mkStore = async limits => mode === 'local' ? { st: await local(limits) } : objectMode(limits);
  test(`[MOCKED/${mode}] concurrent uploads cannot exceed the mission BYTE quota`, async () => {
    const { st } = await mkStore({ maxMissionBytes: 100 }); const rs = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => put(st, i)));
    assert.equal(ok(rs).length, 2); assert.ok(codes(rs).every(c => c === 'mission_quota'), codes(rs).join()); assert.equal((await st.usage(O, 'm1')).bytes, 80);
  });
  test(`[MOCKED/${mode}] concurrent uploads cannot exceed the FILE-COUNT quota`, async () => {
    const { st } = await mkStore({ maxFilesPerMission: 2 }); const rs = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => put(st, i, 10)));
    assert.equal(ok(rs).length, 2); assert.ok(codes(rs).every(c => c === 'mission_file_quota')); assert.equal((await st.usage(O, 'm1')).count, 2);
  });
  test(`[MOCKED/${mode}] concurrent IDENTICAL uploads store exactly one artifact; the rest report duplicate`, async () => {
    const { st } = await mkStore({}); const rs = await Promise.allSettled(Array.from({ length: 6 }, () => st.put(O, mission, { kind: 'input', name: 'same.zip', buf: Buffer.from('identical bytes') })));
    assert.equal(ok(rs).length, 6); assert.equal(ok(rs).filter(r => !r.value.duplicate).length, 1); assert.equal((await st.list(O, 'm1')).length, 1);
  });
  test(`[MOCKED/${mode}] a failed upload releases the lock: later uploads are not blocked`, async () => {
    const { st } = await mkStore({}); await assert.rejects(st.put(O, mission, { kind: 'input', name: 'x.zip', buf: Buffer.alloc(0) }), x => x.code === 'empty_artifact');
    st.hooks.afterTmpWrite = async () => { throw Object.assign(new Error('boom'), { code: 'disk_boom' }); };
    if (mode === 'local') await assert.rejects(put(st, 1), x => x.code === 'disk_boom'); delete st.hooks.afterTmpWrite;
    const r = await Promise.race([put(st, 2), new Promise((_, rej) => setTimeout(() => rej(new Error('deadlock')), 2000))]); assert.ok(r.blobId);
  });
}
test('[MOCKED/local] no orphan bytes or temp files remain after a concurrent burst that hits the quota', async () => {
  const root = await mkdtemp(join(tmpdir(), 'art-')); const st = new ArtifactStore(new MemoryAdapter(), { root, limits: { maxMissionBytes: 100 } }); await Promise.allSettled(Array.from({ length: 8 }, (_, i) => put(st, i)));
  const dir = st.inside(O, 'm1', 'blobs'); const files = await readdir(dir); assert.equal(files.filter(f => f.endsWith('.tmp')).length, 0); assert.equal(files.filter(f => f.endsWith('.bin')).length, 2);
});
test('[MOCKED] uploads to DIFFERENT missions do not block each other', async () => {
  const st = await local({}); const t0 = Date.now(); const rs = await Promise.all(['m1', 'm2', 'm3'].map(id => st.put(O, { id, owner: O }, { kind: 'input', name: 'a.zip', buf: Buffer.from(id) }))); assert.equal(rs.length, 3);
});
