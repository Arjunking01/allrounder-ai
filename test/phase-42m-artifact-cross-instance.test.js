// Phase 4.2m — P1: two ArtifactStore INSTANCES sharing ONE metadata adapter cannot overshoot quotas or duplicate uploads.
// The per-instance promise-chain lock (4.2l) is an optimisation only; correctness comes from adapter-atomic records:
//   blobclaim:  one canonical blob per (mission, content, name, kind) — putIfAbsent to win, CAS takeover (fenced) of stale/failed claims
//   blobusage:  per-mission reservation LEDGER (one entry per blobId) — admitted by CAS, settled by identity on failure / remove(); reconcile merges, never replaces
// Atomicity is the ADAPTER's atomicity: MemoryAdapter here is process-local; FileAdapter is same-host; Upstash/Turso are linearizable.
// No claim of global atomicity beyond the adapter's own contract is made.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { ArtifactStore } from '../api/_lib/artifact-store.js';

const sha = b => createHash('sha256').update(b).digest('hex');

const O = 'owner-42m';
const mission = { id: 'm1', owner: O };
const buf = (ch, n = 40) => Buffer.from(ch.repeat(n));
const limits = { maxFileBytes: 1024, maxMissionBytes: 100, maxFilesPerMission: 2 };
function pair(root, over = {}) { const a = new MemoryAdapter(); return { a, s1: new ArtifactStore(a, { root, limits, ...over }), s2: new ArtifactStore(a, { root, limits, ...over }) }; }
const put = (s, i, name, b) => s.put(O, mission, { kind: 'input', name, buf: b, contentType: 'application/octet-stream' }).then(r => ({ ok: true, r })).catch(x => ({ ok: false, code: x.code }));

test('[MOCKED] cross-instance byte quota: 6 x 40 B uploads (3 per instance) under a 100 B mission limit store <= 100 B total', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arai-art42m-')); const { a, s1, s2 } = pair(root);
  const rs = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((c, i) => put(i % 2 ? s1 : s2, i, `f${i}.txt`, buf(c))));
  const oks = rs.filter(r => r.ok); assert.equal(oks.length, 2, `only 2 x 40 B fit: ${JSON.stringify(rs.map(r => r.code || 'ok'))}`);
  assert.ok(oks.every(r => !r.r.duplicate));
  const u = await s1.usage(O, mission.id); assert.equal(u.bytes, 80); assert.equal(u.count, 2);
  const stored = (await a.list('blob:m1:', 100, { after: '' })).filter(r => r.value.status === 'stored');
  assert.equal(stored.length, 2); assert.equal(stored.reduce((s, r) => s + r.value.size, 0), 80);
});

test('[MOCKED] cross-instance file-count quota: 6 unique uploads (3 per instance) under a 2-file limit store exactly 2', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arai-art42m-')); const { a, s1, s2 } = pair(root, { limits: { ...limits, maxMissionBytes: 1024 } });
  const rs = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((c, i) => put(i % 2 ? s1 : s2, i, `u${i}.txt`, buf(c))));
  assert.equal(rs.filter(r => r.ok).length, 2); assert.equal(rs.filter(r => !r.ok && r.code === 'mission_file_quota').length, 4);
  const counter = { value: await s1.usageLedger('m1') }; assert.equal(counter.value.count, 2);
});

test('[MOCKED] cross-instance duplicate: 6 identical concurrent uploads (3 per instance) yield exactly ONE canonical artifact', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arai-art42m-')); const { a, s1, s2 } = pair(root, { limits: { ...limits, maxMissionBytes: 1024, maxFilesPerMission: 10 } });
  const same = buf('x');
  const rs = await Promise.all([0, 1, 2, 3, 4, 5].map(i => put(i % 2 ? s1 : s2, i, 'same.txt', same)));
  assert.equal(rs.filter(r => r.ok).length, 6);
  assert.equal(rs.filter(r => r.r.duplicate).length, 5, 'exactly one winner; the other five collapse onto it');
  const rows = (await a.list('blob:m1:', 100, { after: '' })).filter(r => r.value.status === 'stored');
  assert.equal(rows.length, 1);
  const counter = { value: await s1.usageLedger('m1') }; assert.equal(counter.value.count, 1); assert.equal(counter.value.bytes, 40);
});

test('[MOCKED] reservation lifecycle: definitive failure releases the admission and the claim; the retry takes the claim over and succeeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arai-art42m-')); const { a, s1 } = pair(root, { limits: { ...limits, maxMissionBytes: 1024 } });
  s1.hooks.afterTmpWrite = () => { throw Object.assign(new Error('disk full'), { code: 'write_failed' }); }; // definitive failure after admission
  const r1 = await put(s1, 0, 'flaky.txt', buf('q'));
  assert.equal(r1.ok, false);
  let counter = { value: await s1.usageLedger('m1') }; assert.equal(counter.value.count, 0, 'definitive failure released the reservation');
  const claim = await a.get(`blobclaim:m1:${sha(buf('q')).slice(0, 32)}:input:${sha('flaky.txt').slice(0, 16)}`);
  assert.equal(claim.value.status, 'failed', 'failed claim does not block a retry');
  s1.hooks.afterTmpWrite = null;
  const r2 = await put(s1, 1, 'flaky.txt', buf('q'));
  assert.equal(r2.ok, true); assert.equal(r2.r.duplicate, undefined);
  counter = { value: await s1.usageLedger('m1') }; assert.equal(counter.value.count, 1);
});

test('[MOCKED] delete releases the slot; reconcile reports a counter consistent with committed rows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arai-art42m-')); const { s1 } = pair(root, { limits: { ...limits, maxMissionBytes: 1024 } });
  const r = await put(s1, 0, 'one.txt', buf('1')); assert.equal(r.ok, true);
  const r2 = await put(s1, 1, 'two.txt', buf('2')); assert.equal(r2.ok, true);
  const full = await put(s1, 2, 'three.txt', buf('3')); assert.equal(full.ok, false); assert.equal(full.code, 'mission_file_quota');
  assert.equal((await s1.remove(O, mission.id, r.r.blobId)), true);
  const after = await put(s1, 3, 'three.txt', buf('3')); assert.equal(after.ok, true, 'deleted slot is reusable');
  const rep = await s1.reconcile(O, mission.id);
  assert.deepEqual({ count: (await s1.usageLedger('m1')).count, bytes: (await s1.usageLedger('m1')).bytes }, { count: 2, bytes: 80 }); assert.ok(rep.ledger, 'reconcile reports the ledger merge');
});
