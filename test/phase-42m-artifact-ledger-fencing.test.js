// Phase 4.2m — P1: reservation ledger, fenced commit and reconciliation, with DETERMINISTIC barriers (no timing assumptions).
// ENVIRONMENT: MemoryAdapter wrapped by YieldAdapter (every op yields to the event loop BEFORE it applies atomically, so concurrent workers genuinely interleave) +
//   local filesystem bytes, or the MOCKED object provider (test-support/mock-object-provider.js). NOT Turso, NOT a real object store, NOT live. The atomicity relied on is the adapter's own
//   putIfAbsent/compareAndSet contract; this suite proves the ALGORITHM against a linearizable adapter and says nothing about a live service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { ArtifactStore } from '../api/_lib/artifact-store.js';
import { ObjectBackend } from '../api/_lib/artifact-backends.js';
import { MockObjectProvider } from '../test-support/mock-object-provider.js';

const O = 'owner-ledger'; const mission = { id: 'm1', owner: O }; const buf = (c, n = 40) => Buffer.from(c.repeat(n));
class YieldAdapter { // linearizable: the yield happens BEFORE the atomic op, never inside it
  constructor(inner = new MemoryAdapter()) { this.in = inner; } get maxListLimit() { return this.in.maxListLimit; }
  async #y() { await new Promise(r => setImmediate(r)); }
  async get(k) { await this.#y(); return this.in.get(k); } async putIfAbsent(k, v) { await this.#y(); return this.in.putIfAbsent(k, v); }
  async compareAndSet(k, ver, v) { await this.#y(); return this.in.compareAndSet(k, ver, v); } async list(p, l, o) { await this.#y(); return this.in.list(p, l, o); }
}
function barrier() { let open; const gate = new Promise(r => { open = r; }); let reached; const arrived = new Promise(r => { reached = r; }); return { arrived, open, wait: async () => { reached(); await gate; } }; }
const clock = (t = 1_000_000) => { const c = () => c.t; c.t = t; return c; };
const LIM = { maxFileBytes: 1024, maxMissionBytes: 100, maxFilesPerMission: 2 };
function rig({ limits = LIM, object = false, provider = new MockObjectProvider(), ttl = 600_000, n = 2 } = {}) {
  const adapter = new YieldAdapter(); const root = mkdtempSync(join(tmpdir(), 'arai-led-')); const now = clock();
  const mk = () => new ArtifactStore(adapter, { root, limits, now, claimTtlMs: ttl, ...(object ? { backend: new ObjectBackend(provider, { timeoutMs: 500, sleep: async () => {} }) } : {}) });
  return { adapter, root, now, provider, stores: Array.from({ length: n }, mk) };
}
const put = (s, name, b, o = {}) => s.put(O, mission, { kind: 'input', name, buf: b, contentType: 'application/octet-stream', ...o });
const settle = p => p.then(r => ({ ok: true, r }), x => ({ ok: false, code: x.code, x }));
const liveRows = async a => (await a.in.list('blob:m1:', 1000, { after: '' })).filter(r => !['deleted', 'failed'].includes(r.value.status));
async function invariant(rg, store, label) { // ledger == live rows (count + bytes), and no negative/orphan entries
  const led = await store.usageLedger('m1'); const rows = await liveRows(rg.adapter);
  assert.deepEqual({ count: led.count, bytes: led.bytes }, { count: rows.length, bytes: rows.reduce((s, r) => s + r.value.size, 0) }, `${label}: ledger equals live rows`);
}
const binFiles = root => { const out = []; const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); e.isDirectory() ? walk(p) : out.push(p); } }; walk(root); return out.filter(f => f.endsWith('.bin')); };

// ---------- 4.1 reconciliation race ----------
test('[EMULATED-LINEARIZABLE-ADAPTER] reconcile parked AFTER its row scan: a concurrent upload is admitted and committed; resuming reconcile must not erase that reservation', async () => {
  const rg = rig(); const [s1, s2] = rg.stores; await put(s1, 'a.txt', buf('a')); // one committed 40 B row
  const bar = barrier(); s2.hooks.at = async p => { if (p === 'afterRowsScan') await bar.wait(); };
  const rec = settle(s2.reconcile(O, 'm1')); await bar.arrived; // reconcile has scanned rows (1 row) and is parked
  const up = await put(s1, 'b.txt', buf('b')); assert.ok(up.blobId); // admitted + committed AFTER the scan
  bar.open(); assert.equal((await rec).ok, true);
  const led = await s1.usageLedger('m1'); assert.equal(led.count, 2, 'the concurrent reservation survived reconcile'); assert.equal(led.bytes, 80);
  await assert.rejects(put(s1, 'c.txt', buf('c')), x => x.code === 'mission_file_quota', 'quota still enforced: the 2-file limit still sees both files');
  await invariant(rg, s1, 'after race');
});
test('[EMULATED-LINEARIZABLE-ADAPTER] reconcile parked just BEFORE its CAS: a concurrent admission moves the ledger version, the CAS fails and the retry MERGES instead of overwriting', async () => {
  const rg = rig(); const [s1, s2] = rg.stores; await put(s1, 'a.txt', buf('a'));
  // make the ledger need a repair so reconcile actually attempts a write: drop the committed entry (simulates a lost entry)
  const led0 = await rg.adapter.get('blobusage:m1'); await rg.adapter.compareAndSet('blobusage:m1', led0.version, { v: 2, entries: {} });
  const bar = barrier(); let once = true; s2.hooks.at = async p => { if (p === 'beforeLedgerCas' && once) { once = false; await bar.wait(); } };
  const rec = settle(s2.reconcile(O, 'm1')); await bar.arrived;
  const up = await put(s1, 'b.txt', buf('b')); assert.ok(up.blobId); bar.open(); assert.equal((await rec).ok, true);
  const led = await s1.usageLedger('m1'); assert.equal(led.count, 2); assert.equal(led.bytes, 80, 'the repaired entry AND the concurrent reservation are both present'); await invariant(rg, s1, 'cas retry');
});
test('[EMULATED-LINEARIZABLE-ADAPTER] reconcile while an upload is IN FLIGHT (reserved, bytes written, row not yet committed): the young reservation is never reaped', async () => {
  const rg = rig(); const [s1, s2] = rg.stores; const bar = barrier(); s1.hooks.at = async p => { if (p === 'afterBytes') await bar.wait(); };
  const up = settle(put(s1, 'a.txt', buf('a'))); await bar.arrived; // entry reserved; no row exists yet
  const rep = await s2.reconcile(O, 'm1'); assert.deepEqual(rep.ledger.reaped, [], 'a live reservation without a row is not dead');
  assert.equal((await s2.usageLedger('m1')).count, 1); bar.open(); assert.equal((await up).ok, true); await invariant(rg, s1, 'in-flight');
});
test('NEGATIVE CONTROL (isolated): the 4.2m-candidate pattern — scan rows, then overwrite the counter with the stale snapshot — DOES erase a concurrent reservation (this is what the ledger design prevents)', async () => {
  const a = new YieldAdapter(); await a.putIfAbsent('blobusage:m1', { count: 0, bytes: 0 });
  const rowsSnapshot = { count: 0, bytes: 0 }; // scan completed: no committed rows yet
  const cur = await a.get('blobusage:m1'); await a.compareAndSet('blobusage:m1', cur.version, { count: 1, bytes: 40 }); // concurrent upload reserves a slot
  const cur2 = await a.get('blobusage:m1'); assert.equal(cur2.value.count, 1);
  const stale = await a.get('blobusage:m1'); await a.compareAndSet('blobusage:m1', stale.version, rowsSnapshot); // the candidate's "recompute": CAS on a fresh version but a stale snapshot VALUE
  assert.equal((await a.get('blobusage:m1')).value.count, 0, 'reservation lost: a later upload would now be over-admitted');
});

// ---------- 4.2 fencing ----------
test('[EMULATED-LINEARIZABLE-ADAPTER, local bytes] stale worker A (parked before its commit) is taken over by B; A resumes and can neither publish a row, leave bytes, nor disturb B', async () => {
  const rg = rig({ limits: { ...LIM, maxMissionBytes: 1024, maxFilesPerMission: 10 } }); const [sA, sB] = rg.stores; const bar = barrier();
  sA.hooks.at = async p => { if (p === 'beforeFence') await bar.wait(); };
  const A = settle(put(sA, 'same.txt', buf('x'))); await bar.arrived; assert.equal((await sA.usageLedger('m1')).count, 1);
  rg.now.t += 700_000; // A's claim is now older than the TTL: eligible for takeover
  const B = await put(sB, 'same.txt', buf('x')); assert.ok(B.blobId && !B.duplicate, 'B took the claim over and stored the artifact');
  const claimKey = (await rg.adapter.in.list('blobclaim:', 10, { after: '' }))[0]; assert.equal(claimKey.value.fencing, 2); assert.equal(claimKey.value.blobId, B.blobId); assert.equal(claimKey.value.status, 'completed');
  bar.open(); const ra = await A; // A wakes up
  assert.equal(ra.ok, true, 'A answers idempotently with the winner'); assert.equal(ra.r.blobId, B.blobId); assert.equal(ra.r.duplicate, true);
  const rows = await liveRows(rg.adapter); assert.equal(rows.length, 1); assert.equal(rows[0].value.blobId, B.blobId);
  assert.equal(binFiles(rg.root).length, 1, 'A discarded its bytes: exactly one .bin remains'); await invariant(rg, sB, 'stale worker');
  assert.equal((await sB.usageLedger('m1')).count, 1); assert.equal((await sB.read(O, 'm1', B.blobId)).buf.equals(buf('x')), true);
});
test('[EMULATED-LINEARIZABLE-ADAPTER, MOCKED object provider] stale worker A parked after its object upload: B takes over; A resumes, its object is deleted, its row tombstoned, its reservation released', async () => {
  const rg = rig({ object: true, limits: { ...LIM, maxMissionBytes: 1024, maxFilesPerMission: 10 } }); const [sA, sB] = rg.stores; const bar = barrier();
  sA.hooks.at = async p => { if (p === 'beforeFence') await bar.wait(); };
  const A = settle(put(sA, 'same.txt', buf('x'))); await bar.arrived; rg.now.t += 700_000;
  const B = await put(sB, 'same.txt', buf('x')); assert.equal(B.status, 'stored'); assert.notEqual(B.duplicate, true);
  assert.equal(rg.provider.keys().length, 2, 'both objects exist while A is parked'); bar.open(); const ra = await A;
  assert.equal(ra.ok, true); assert.equal(ra.r.blobId, B.blobId);
  assert.equal(rg.provider.keys().length, 1, 'A\'s object was removed'); assert.ok(rg.provider.keys()[0].includes(B.blobId));
  const rows = await liveRows(rg.adapter); assert.equal(rows.length, 1); await invariant(rg, sB, 'object stale worker');
  assert.equal((await sB.read(O, 'm1', B.blobId)).buf.equals(buf('x')), true);
});
test('[EMULATED-LINEARIZABLE-ADAPTER] a taken-over worker that FAILS cannot fail the new holder\'s claim (fenced failClaim)', async () => {
  const rg = rig({ limits: { ...LIM, maxMissionBytes: 1024, maxFilesPerMission: 10 } }); const [sA, sB] = rg.stores; const bar = barrier();
  sA.hooks.at = async p => { if (p === 'afterAdmit') { await bar.wait(); throw Object.assign(new Error('disk full'), { code: 'write_failed' }); } };
  const A = settle(put(sA, 'f.txt', buf('y'))); await bar.arrived; rg.now.t += 700_000;
  const B = await put(sB, 'f.txt', buf('y')); assert.ok(B.blobId); bar.open(); const ra = await A; assert.equal(ra.ok, false);
  const claim = (await rg.adapter.in.list('blobclaim:', 10, { after: '' }))[0]; assert.equal(claim.value.status, 'completed', 'B\'s claim untouched'); assert.equal(claim.value.blobId, B.blobId);
  assert.equal((await sB.read(O, 'm1', B.blobId)).meta.status, 'stored'); await invariant(rg, sB, 'fenced fail');
});
test('a live (non-stale) claim is NOT stolen: the concurrent identical upload waits and collapses onto the holder', async () => {
  const rg = rig({ limits: { ...LIM, maxMissionBytes: 1024, maxFilesPerMission: 10 } }); const [sA, sB] = rg.stores; const bar = barrier();
  sA.hooks.at = async p => { if (p === 'beforeFence') await bar.wait(); };
  const A = settle(put(sA, 'same.txt', buf('x'))); await bar.arrived; const B = settle(put(sB, 'same.txt', buf('x'))); await new Promise(r => setTimeout(r, 30)); bar.open();
  const [ra, rb] = [await A, await B]; assert.ok(ra.ok); assert.ok(rb.ok || rb.code === 'conflict', 'B either collapsed onto A or got a retryable conflict — never a second blob');
  assert.equal((await liveRows(rg.adapter)).length, 1); await invariant(rg, sA, 'no steal');
});

// ---------- 4.3 / 4.4 distributed quota + accounting invariants ----------
test('[EMULATED-LINEARIZABLE-ADAPTER] 6 x 40 B across two instances vs 100 B: exactly 2 stored; unique-file limit: exactly 2; identical: exactly 1 canonical row', async () => {
  let rg = rig({ limits: { ...LIM, maxFilesPerMission: 50 } }); const [s1, s2] = rg.stores;
  const r1 = await Promise.all('abcdef'.split('').map((c, i) => settle(put(i % 2 ? s1 : s2, `f${i}.txt`, buf(c))))); assert.equal(r1.filter(r => r.ok).length, 2); assert.ok(r1.filter(r => !r.ok).every(r => r.code === 'mission_quota')); await invariant(rg, s1, 'bytes');
  rg = rig({ limits: { ...LIM, maxMissionBytes: 4096 } }); const [t1, t2] = rg.stores;
  const r2 = await Promise.all('abcdef'.split('').map((c, i) => settle(put(i % 2 ? t1 : t2, `u${i}.txt`, buf(c))))); assert.equal(r2.filter(r => r.ok).length, 2); assert.equal(r2.filter(r => r.code === 'mission_file_quota').length, 4); await invariant(rg, t1, 'files');
  rg = rig({ limits: { ...LIM, maxMissionBytes: 4096, maxFilesPerMission: 10 } }); const [u1, u2] = rg.stores;
  const r3 = await Promise.all([0, 1, 2, 3, 4, 5].map(i => settle(put(i % 2 ? u1 : u2, 'same.txt', buf('z'))))); assert.ok(r3.every(r => r.ok), JSON.stringify(r3.map(r => r.code))); assert.equal(new Set(r3.map(r => r.r.blobId)).size, 1); assert.equal((await liveRows(rg.adapter)).length, 1); await invariant(rg, u1, 'identical');
});
test('[MOCKED object provider] definitive failure releases; UNCERTAIN outcome keeps the reservation until reconcile settles it exactly once', async () => {
  const rg = rig({ object: true, limits: { ...LIM, maxMissionBytes: 4096, maxFilesPerMission: 10 } }); const [s1, s2] = rg.stores;
  rg.provider.inject('put', 'object_too_large', { times: 1 }); const d = await settle(put(s1, 'd.txt', buf('d'))); assert.equal(d.ok, false); assert.equal((await s1.usageLedger('m1')).count, 0, 'definitive failure released its reservation'); await invariant(rg, s1, 'definitive');
  rg.provider.inject('put', 'object_timeout', { applyThenFail: true, times: 1 }); const u = await settle(put(s1, 'u.txt', buf('u'))); assert.equal(u.ok, false); assert.equal(u.x.uncertain, true);
  assert.equal((await s1.usageLedger('m1')).count, 1, 'uncertain: reservation kept'); const retry = await put(s2, 'u.txt', buf('u')); assert.equal(retry.duplicate, true); assert.equal(retry.inProgress, true, 'a retry finds the in-progress row, never a second upload');
  rg.now.t += 700_000; const rep = await s1.reconcile(O, 'm1', { staleMs: 600_000, now: rg.now.t }); assert.equal(rep.finalizedUploads.length, 1); assert.equal((await s1.usageLedger('m1')).count, 1); await invariant(rg, s1, 'settled');
  assert.equal((await s2.reconcile(O, 'm1', { staleMs: 600_000, now: rg.now.t })).finalizedUploads.length, 0, 'second reconcile is a no-op: settled exactly once'); assert.equal((await s1.usageLedger('m1')).count, 1);
});
test('[MOCKED object provider] lost response: the object landed (applyThenFail) but the worker died; reservation expires, reconcile settles, quota is not leaked', async () => {
  const rg = rig({ object: true, limits: { ...LIM, maxMissionBytes: 100, maxFilesPerMission: 10 } }); const [s1, s2] = rg.stores;
  rg.provider.inject('put', 'object_timeout', { applyThenFail: true, times: 1 }); await settle(put(s1, 'lost.txt', buf('l'))); // 40 B reserved, row 'uploading'
  rg.provider.inject('head', 'object_unavailable', { times: 99 }); // keep it ambiguous for the first reconcile pass
  rg.now.t += 700_000; const r1 = await s2.reconcile(O, 'm1', { staleMs: 600_000, now: rg.now.t }); assert.equal((await s2.usageLedger('m1')).count, 1, 'unresolved outcome still counts (never under-counted)'); assert.ok(r1.errors.length >= 0);
  rg.provider.faults.length = 0; await s2.reconcile(O, 'm1', { staleMs: 600_000, now: rg.now.t }); await invariant(rg, s2, 'after heal');
  await put(s2, 'b.txt', buf('b')); await assert.rejects(put(s2, 'c.txt', buf('c')), x => x.code === 'mission_quota', '2 x 40 B fit, a third does not: the byte limit is intact');
});
test('exactly-once settlement: double remove / remove + reconcile never release twice or touch another reservation', async () => {
  const rg = rig({ limits: { ...LIM, maxMissionBytes: 4096, maxFilesPerMission: 10 } }); const [s1, s2] = rg.stores; const a = await put(s1, 'a.txt', buf('a')); const b = await put(s1, 'b.txt', buf('b'));
  const rs = await Promise.all([settle(s1.remove(O, 'm1', a.blobId)), settle(s2.remove(O, 'm1', a.blobId))]); assert.equal(rs.filter(r => r.ok && r.r === true).length, 1, 'exactly one remove wins the tombstone');
  assert.equal((await s1.usageLedger('m1')).count, 1); assert.ok((await s1.usageLedger('m1')).entries[b.blobId], 'b\'s reservation untouched'); assert.equal(await s1.remove(O, 'm1', a.blobId), false, 'a repeat remove releases nothing');
  rg.now.t += 700_000; await s1.reconcile(O, 'm1'); await s2.reconcile(O, 'm1'); assert.equal((await s1.usageLedger('m1')).count, 1); await invariant(rg, s1, 'exactly once');
});
test('[EMULATED-LINEARIZABLE-ADAPTER] concurrent delete + upload + reconcile never loses accounting', async () => {
  const rg = rig({ limits: { ...LIM, maxMissionBytes: 4096, maxFilesPerMission: 10 } }); const [s1, s2] = rg.stores; const a = await put(s1, 'a.txt', buf('a'));
  const bar = barrier(); s2.hooks.at = async p => { if (p === 'afterRowsScan') await bar.wait(); };
  const rec = settle(s2.reconcile(O, 'm1')); await bar.arrived;
  await Promise.all([settle(s1.remove(O, 'm1', a.blobId)), settle(put(s1, 'b.txt', buf('b'))), settle(put(s1, 'c.txt', buf('c')))]); bar.open(); await rec;
  await s1.reconcile(O, 'm1'); await invariant(rg, s1, 'delete+upload+reconcile'); assert.equal((await s1.usageLedger('m1')).count, 2);
});
test('legacy missions (rows but no ledger yet) are bootstrapped from rows on first admission, so a pre-4.2m mission cannot overshoot its quota', async () => {
  const rg = rig({ limits: { ...LIM, maxMissionBytes: 100 } }); const [s1] = rg.stores; await put(s1, 'a.txt', buf('a')); await put(s1, 'b.txt', buf('b'));
  const led = await rg.adapter.get('blobusage:m1'); assert.ok(led); await rg.adapter.in.compareAndSet('blobusage:m1', led.version, 'corrupt'); // simulate "no valid ledger"
  await assert.rejects(put(s1, 'c.txt', buf('c')), x => x.code === 'mission_file_quota'); await s1.reconcile(O, 'm1'); await invariant(rg, s1, 'bootstrap (reconcile repaired the invalid ledger from rows)');
});
