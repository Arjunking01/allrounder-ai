// Phase 4.2n — ArtifactStore under UNCERTAIN adapter outcomes (lost responses). ENVIRONMENT: FaultAdapter (MemoryAdapter + injected applyThenFail / fail) + local filesystem bytes.
// MOCKED: NOT live Turso. Invariant under test: accounting may OVERcount transiently, but must never UNDERcount a live row, and a lost response must never publish a stale row or leak bytes.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { ArtifactStore } from '../api/_lib/artifact-store.js'; import { FaultAdapter } from '../test-support/fault-adapter.js';
const O = 'owner-faults'; const mission = { id: 'm1', owner: O }; const buf = (c, n = 40) => Buffer.from(c.repeat(n));
const clock = (t = 5_000_000) => { const c = () => c.t; c.t = t; return c; };
function rig(limits = { maxFileBytes: 1024, maxMissionBytes: 4096, maxFilesPerMission: 2 }) { const fa = new FaultAdapter(); const root = mkdtempSync(join(tmpdir(), 'arai-f-')); const now = clock(); return { fa, root, now, s: new ArtifactStore(fa, { root, limits, now, claimTtlMs: 600_000 }) }; }
const put = (s, n, b) => s.put(O, mission, { kind: 'input', name: n, buf: b, contentType: 'application/octet-stream' });
const bins = root => { const o = []; const w = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); e.isDirectory() ? w(p) : o.push(p); } }; w(root); return o.filter(f => f.endsWith('.bin')); };
const live = async fa => (await fa.base.list('blob:m1:', 1000, { after: '' })).filter(r => !['deleted', 'failed'].includes(r.value.status));
const noUndercount = async (s, fa, label) => { const led = await s.usageLedger('m1'); const rows = await live(fa); for (const r of rows) assert.ok(led.entries[r.value.blobId], `${label}: live row ${r.value.blobId} has a ledger entry (never undercounted)`); return { led, rows }; };

test('[MOCKED] lost response on the metadata ROW commit (row applied, error thrown): the live row stays accounted, a retry returns it, nothing is leaked or double-stored', async () => {
  const { fa, root, s } = rig(); fa.block('adapter_timeout', ['putIfAbsent'], /^blob:m1:/, { applyThenFail: true, times: 1 });
  await assert.rejects(put(s, 'a.txt', buf('a'))); fa.clear();
  const { led, rows } = await noUndercount(s, fa, 'after lost row response'); assert.equal(rows.length, 1, 'the row really was committed'); assert.equal(led.count, 1);
  const retry = await put(s, 'a.txt', buf('a')); assert.equal(retry.duplicate, true, 'retry collapses onto the committed row'); assert.equal(retry.blobId, rows[0].value.blobId);
  assert.equal((await live(fa)).length, 1); assert.equal(bins(root).length, 1); assert.equal((await s.usageLedger('m1')).count, 1);
  assert.equal((await s.read(O, 'm1', retry.blobId)).buf.equals(buf('a')), true, 'bytes were kept');
});
test('[MOCKED] definitive failure on the row commit (nothing applied): bytes removed, reservation released, retry succeeds', async () => {
  const { fa, root, s } = rig(); fa.block('adapter_down', ['putIfAbsent'], /^blob:m1:/, { times: 1 }); await assert.rejects(put(s, 'a.txt', buf('a'))); fa.clear();
  assert.equal(bins(root).length, 0, 'no orphan bytes'); assert.equal((await s.usageLedger('m1')).count, 0); const ok = await put(s, 'a.txt', buf('a')); assert.ok(ok.blobId && !ok.duplicate); await noUndercount(s, fa, 'definitive');
});
test('[MOCKED] lost response on the FENCE commit (claim CAS applied, error thrown): treated as not-committed — bytes discarded, reservation released, no row; a retry takes over and succeeds exactly once', async () => {
  const { fa, root, s } = rig(); fa.block('adapter_timeout', ['compareAndSet'], /^blobclaim:/, { applyThenFail: true, times: 1 });
  await assert.rejects(put(s, 'a.txt', buf('a'))); fa.clear();
  assert.equal((await live(fa)).length, 0, 'no row was published'); assert.equal(bins(root).length, 0, 'bytes discarded'); assert.equal((await s.usageLedger('m1')).count, 0, 'its reservation was released');
  const ok = await put(s, 'a.txt', buf('a')); assert.ok(ok.blobId && !ok.duplicate); assert.equal((await live(fa)).length, 1); assert.equal(bins(root).length, 1); await noUndercount(s, fa, 'fence lost response');
});
test('[MOCKED] lost response on ledger ADMISSION: transient OVERcount only; quota stays conservative and reconcile heals it after the claim TTL', async () => {
  const { fa, now, s } = rig(); fa.block('adapter_timeout', ['putIfAbsent', 'compareAndSet'], /^blobusage:/, { applyThenFail: true, times: 1 });
  await assert.rejects(put(s, 'a.txt', buf('a'))); fa.clear();
  const phantom = await s.usageLedger('m1'); assert.equal(phantom.count, 1, 'reservation was applied though the caller saw an error'); assert.equal((await live(fa)).length, 0);
  await put(s, 'b.txt', buf('b')); await assert.rejects(put(s, 'c.txt', buf('c')), x => x.code === 'mission_file_quota', 'conservative: the phantom still counts toward the limit (never under-admits)');
  now.t += 700_000; const rep = await s.reconcile(O, 'm1'); assert.equal(rep.ledger.reaped.length, 1, 'the phantom is reaped only after the TTL'); assert.equal((await s.usageLedger('m1')).count, 1); await put(s, 'c.txt', buf('c')); await noUndercount(s, fa, 'admission');
});
test('[MOCKED] lost response on RELEASE (remove): ledger heals; a failed (not applied) release leaves an overcount that reconcile reaps; never a double release', async () => {
  const { fa, now, s } = rig(); const a = await put(s, 'a.txt', buf('a')); const b = await put(s, 'b.txt', buf('b'));
  fa.block('adapter_timeout', ['compareAndSet'], /^blobusage:/, { applyThenFail: true, times: 1 }); await s.remove(O, 'm1', a.blobId); fa.clear(); // release applied, response lost
  let led = await s.usageLedger('m1'); assert.equal(led.count, 1); assert.ok(led.entries[b.blobId], "b untouched");
  fa.block('adapter_down', ['compareAndSet'], /^blobusage:/, { times: 99 }); await s.remove(O, 'm1', b.blobId); fa.clear(); // release NOT applied
  led = await s.usageLedger('m1'); assert.equal(led.count, 1, 'overcount (safe direction): the row is dead but the entry remains'); assert.equal((await live(fa)).length, 0);
  now.t += 700_000; await s.reconcile(O, 'm1'); assert.equal((await s.usageLedger('m1')).count, 0, 'reconcile reaps it'); await put(s, 'c.txt', buf('c'));
});
test('[MOCKED] lost response on the remove TOMBSTONE: the retry settles the ledger immediately (no waiting for reconcile) and never touches a live reservation', async () => {
  const { fa, root, s } = rig(); const a = await put(s, 'a.txt', buf('a'));
  fa.block('adapter_timeout', ['compareAndSet'], /^blob:m1:/, { applyThenFail: true, times: 1 }); await assert.rejects(s.remove(O, 'm1', a.blobId)); fa.clear();
  assert.equal((await live(fa)).length, 0, 'tombstone landed'); assert.equal((await s.usageLedger('m1')).count, 1, 'entry still held: the first remove died before releasing');
  assert.equal(await s.remove(O, 'm1', a.blobId), false, 'repeat remove reports nothing to delete'); assert.equal((await s.usageLedger('m1')).count, 0, 'but it settles the dead row\'s reservation by identity');
  assert.equal(await s.remove(O, 'm1', 'b-does-not-exist'), false); assert.equal(bins(root).length, 1, 'bytes of the tombstoned row remain until reconcile/cleanup (documented): never a stale live row');
});
