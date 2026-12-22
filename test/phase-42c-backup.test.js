// Phase 4.2c — export pagination, crash-safe journaled import/rollback, import races. ALL MOCKED (in-memory / temp-dir adapters, deterministic fault hooks). NOT a live database test.
import { importApproved } from '../test-support/import-approval.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryAdapter, FileAdapter } from '../api/_lib/task-store.js';
import { exportMetadata, importMetadata, rollbackImport, recoverImport, recoverAllImports, checksumRecords, EXPORT_SCHEMA, EXPORT_VERSION } from '../api/_lib/store-backup.js';

const O = 'owner-1'; const pad = n => String(n).padStart(6, '0');
async function seed(a, n, owner = O) { for (let i = 0; i < n; i++) await a.putIfAbsent(`notif:${owner}:n${pad(i)}`, { owner, i }); }
const mkBundle = (records, owner = O) => { const rs = records.map(r => ({ key: r.key, value: r.value, version: 1 })).sort((x, y) => (x.key < y.key ? -1 : 1)); return { schema: EXPORT_SCHEMA, schemaVersion: EXPORT_VERSION, owner, count: rs.length, sha256: checksumRecords(rs), records: rs }; };
const snap = async a => JSON.stringify((await a.list('', 100000, { after: '' })).map(r => [r.key, r.value]));
const crash = (point, nth = 1) => { let n = 0; return { at: async p => { if (p === point && ++n === nth) throw Object.assign(new Error('simulated process death'), { simulatedCrash: true }); } }; };
const FUTURE = () => Date.now() + 10 * 60_000; // a "new instance" after every lease has expired

// ------------------------------------------------------------------ 4.3 export pagination
for (const n of [999, 1000, 1001, 3500]) test(`[MOCKED] export: ${n} records are all retrieved, ordered, counted and checksum-verified`, async () => {
  const a = new MemoryAdapter(); await seed(a, n); await seed(a, 5, 'other');
  const b = await exportMetadata(a, O, { pageSize: 1000 });
  assert.equal(b.count, n); assert.equal(b.records.length, n); assert.equal(b.completeness.complete, true); assert.equal(b.completeness.truncated, false); assert.equal(b.completeness.perPrefix['notif:'], n);
  assert.deepEqual(b.records.map(r => r.key), [...b.records.map(r => r.key)].sort()); assert.equal(b.sha256, checksumRecords(b.records));
  if (n > 1000) assert.ok(b.completeness.pages >= 3, 'multiple pages were actually fetched');
});
test('[MOCKED] export: overlapping pages are de-duplicated and counted; a conflicting duplicate fails; ignoring the cursor fails; mid-way failure never yields a partial export', async () => {
  const a = new MemoryAdapter(); await seed(a, 25);
  const overlap = new Proxy(a, { get: (t, p) => p === 'list' ? async (pre, lim, { after } = {}) => t.list(pre, lim, { after: after ? after.slice(0, -1) + String.fromCharCode(after.charCodeAt(after.length - 1) - 1) : after }) : (typeof t[p] === 'function' ? t[p].bind(t) : t[p]) }); // each page re-sends the previous page's last record
  const b = await exportMetadata(overlap, O, { pageSize: 10 }); assert.equal(b.count, 25); assert.ok(b.completeness.duplicatesDropped > 0);
  let calls = 0; let prevLast = null; const conflicting = { kind: 'x', list: async (pre, lim, o) => { const r = await a.list(pre, lim, o); if (pre === 'notif:' && ++calls === 2 && prevLast) { return [{ ...prevLast, value: { changed: true }, version: 9 }, ...r]; } if (pre === 'notif:' && r.length) prevLast = r[r.length - 1]; return r; } };
  await assert.rejects(exportMetadata(conflicting, O, { pageSize: 10 }), x => x.code === 'export_inconsistent');
  const ignoresCursor = new Proxy(a, { get: (t, p) => p === 'list' ? async (pre, lim) => t.list(pre, 3) : (typeof t[p] === 'function' ? t[p].bind(t) : t[p]) }); // silently caps at 3 and ignores `after`
  await assert.rejects(exportMetadata(ignoresCursor, O, { pageSize: 10 }), x => x.code === 'export_incomplete' || x.code === 'export_pagination_stalled' || x.code === 'export_unordered');
  let n = 0; const dies = new Proxy(a, { get: (t, p) => p === 'list' ? async (...x) => { if (++n === 2) throw Object.assign(new Error('boom'), { code: 'storage_unavailable' }); return t.list(...x); } : (typeof t[p] === 'function' ? t[p].bind(t) : t[p]) });
  await assert.rejects(exportMetadata(dies, O, { pageSize: 10 }), x => x.code === 'storage_unavailable');
  const corrupt = new Proxy(a, { get: (t, p) => p === 'list' ? async () => { throw Object.assign(new Error('Stored record is invalid'), { code: 'storage_corrupt_record' }); } : (typeof t[p] === 'function' ? t[p].bind(t) : t[p]) });
  await assert.rejects(exportMetadata(corrupt, O), x => x.code === 'storage_corrupt_record');
});
test('[MOCKED] export: size limit fails visibly instead of truncating', async () => {
  const a = new MemoryAdapter(); await seed(a, 50);
  await assert.rejects(exportMetadata(a, O, { maxRecords: 40 }), x => x.code === 'export_too_large'); await assert.rejects(exportMetadata(a, O, { maxBytes: 200 }), x => x.code === 'export_too_large'); await assert.rejects(exportMetadata(a, O, { maxScanned: 10 }), x => x.code === 'export_too_large');
  assert.equal((await exportMetadata(a, O, { maxRecords: 50 })).count, 50);
});
test('[MOCKED] export: FileAdapter (hash-named files) pages in deterministic key order too', async () => {
  const a = new FileAdapter(await mkdtemp(join(tmpdir(), 'exp-'))); await seed(a, 37); const b = await exportMetadata(a, O, { pageSize: 8 });
  assert.equal(b.count, 37); assert.deepEqual(b.records.map(r => r.key), [...b.records.map(r => r.key)].sort());
});

// ------------------------------------------------------------------ 4.4 import race
function racing(base, key, competing) { let armed = true; return new Proxy(base, { get: (t, p) => p === 'putIfAbsent' ? async (k, v) => { if (armed && k === key) { armed = false; await t.putIfAbsent(k, competing); } return t.putIfAbsent(k, v); } : (typeof t[p] === 'function' ? t[p].bind(t) : t[p]) }); }
test('[MOCKED] import race: identical competing insert is a skip; DIFFERENT competing insert is a conflict that preserves the other writer', async () => {
  const recs = [{ key: `notif:${O}:a`, value: { id: 'a', event: 'completed', at: 1, readAt: null, owner: O, v: 'A' } }, { key: `notif:${O}:b`, value: { id: 'b', event: 'completed', at: 1, readAt: null, owner: O, v: 'B' } }, { key: `notif:${O}:c`, value: { id: 'c', event: 'completed', at: 1, readAt: null, owner: O, v: 'C' } }]; const bundle = mkBundle(recs);
  let a = new MemoryAdapter(); let r = await importApproved(racing(a, recs[1].key, { id: 'b', event: 'completed', at: 1, readAt: null, owner: O, v: 'B' }), O, bundle); assert.equal(r.status, 'imported'); assert.ok(r.skipped.includes(recs[1].key)); assert.ok(!r.written.includes(recs[1].key)); assert.equal((await a.get(recs[2].key)).value.v, 'C');
  const jr = await a.get(`importjournal:${O}:${r.journalId}`); assert.equal(jr.value.ops.find(o => o.key === recs[1].key).competing, true, 'not owned by the import, so never rolled back');
  a = new MemoryAdapter(); r = await importApproved(racing(a, recs[1].key, { id: 'b', event: 'completed', at: 1, readAt: null, owner: O, v: 'OTHER' }), O, bundle); assert.equal(r.status, 'partial_failure'); assert.deepEqual(r.problems, ['conflict']);
  assert.equal((await a.get(recs[1].key)).value.v, 'OTHER', 'competing writer data preserved'); assert.equal(await a.get(recs[2].key), null, 'import stopped at the conflict');
  const rb = await rollbackImport(a, O, r.journalId); assert.equal(rb.status, 'rolled_back'); assert.equal((await a.get(recs[1].key)).value.v, 'OTHER', 'rollback never deletes the competitor'); assert.equal(await a.get(recs[0].key), null, 'our own created record is removed');
});
test('[MOCKED] import: a record changed between plan and write is a conflict (version-checked), never overwritten', async () => {
  const a = new MemoryAdapter(); await a.putIfAbsent(`notif:${O}:a`, { id: 'a', event: 'completed', at: 1, readAt: null, owner: O, v: 'old' }); const bundle = mkBundle([{ key: `notif:${O}:a`, value: { id: 'a', event: 'completed', at: 1, readAt: null, owner: O, v: 'new' } }]);
  const sneaky = new Proxy(a, { get: (t, p) => p === 'compareAndSet' ? async (k, ver, v) => { if (!k.startsWith('notif:')) return t.compareAndSet(k, ver, v); const c = await t.get(k); await t.compareAndSet(k, c.version, { owner: O, v: 'third-party' }); return t.compareAndSet(k, ver, v); } : (typeof t[p] === 'function' ? t[p].bind(t) : t[p]) });
  const r = await importApproved(sneaky, O, bundle, { approveOverwrite: true }); assert.equal(r.status, 'partial_failure'); assert.equal((await a.get(`notif:${O}:a`)).value.v, 'third-party');
});

// ------------------------------------------------------------------ 4.2 crash matrix (import)
async function fixture() {
  const a = new MemoryAdapter(); await a.putIfAbsent(`notif:${O}:b`, { id: 'b', event: 'completed', at: 1, readAt: null, owner: O, v: 'old-b' });
  const recs = [{ key: `notif:${O}:a`, value: { id: 'a', event: 'completed', at: 1, readAt: null, owner: O, v: 'new-a' } }, { key: `notif:${O}:b`, value: { id: 'b', event: 'completed', at: 1, readAt: null, owner: O, v: 'new-b' } }, { key: `notif:${O}:c`, value: { id: 'c', event: 'completed', at: 1, readAt: null, owner: O, v: 'new-c' } }];
  return { a, bundle: mkBundle(recs), before: await snap(a) };
}
const dataOnly = async a => JSON.stringify((await a.list('notif:', 1000, { after: '' })).map(r => [r.key, r.value]));
for (const [label, point, nth, expectMutated] of [['1 before the journal exists', 'before_journal', 1, false], ['2 after intent persisted (first op)', 'after_intent_persist', 1, false], ['3 before the record mutation', 'before_mutation', 2, false], ['4 after mutation, before confirmation', 'after_mutation', 2, true], ['5 after confirmation', 'after_confirm', 2, true]])
  test(`[MOCKED] crash boundary ${label}: new instance reconciles from stored data and rollback restores the exact prior state`, async () => {
    const { a, bundle, before } = await fixture(); const dataBefore = await dataOnly(a);
    await assert.rejects(importApproved(a, O, bundle, { approveOverwrite: true, hooks: crash(point, nth) }), x => x.simulatedCrash === true);
    const journals = await a.list(`importjournal:${O}:`, 10);
    if (point === 'before_journal') { assert.equal(journals.length, 0); assert.equal(await dataOnly(a), dataBefore); return; }
    assert.equal(journals.length, 1); assert.equal(journals[0].value.status, 'applying', 'evidence of the interrupted import is durable');
    await assert.rejects(rollbackImport(a, O, journals[0].key.split(':')[2]), x => x.code === 'import_in_progress'); // live lease: nobody may roll back under a running import
    const sweep = await recoverAllImports(a, O, { hooks: { now: FUTURE } }); assert.equal(sweep.length, 1); assert.equal(sweep[0].status, 'interrupted');
    const jid = journals[0].key.split(':')[2]; const j = (await a.get(journals[0].key)).value;
    const opB = j.ops.find(o => o.key === `notif:${O}:b`); const opA = j.ops.find(o => o.key === `notif:${O}:a`);
    if (point === 'after_mutation') assert.equal(opB.state, 'confirmed', 'applied-but-unconfirmed op is settled from the real record'); if (point === 'before_mutation') assert.equal(opB.state, 'planned');
    assert.equal(opA.state, point === 'after_intent_persist' ? 'planned' : 'confirmed');
    const rb = await rollbackImport(a, O, jid, { hooks: { now: FUTURE } }); assert.equal(rb.status, 'rolled_back'); assert.equal(await dataOnly(a), dataBefore, 'state identical to before the import');
    const again = await rollbackImport(a, O, jid); assert.equal(again.alreadyRolledBack, true);
    void expectMutated; void before;
  });
test('[MOCKED] re-running the same import after a crash is idempotent (identical records skipped, nothing doubled)', async () => {
  const { a, bundle } = await fixture(); await assert.rejects(importApproved(a, O, bundle, { approveOverwrite: true, hooks: crash('after_confirm', 2) }), x => x.simulatedCrash);
  const r = await importApproved(a, O, bundle, { approveOverwrite: true }); assert.equal(r.status, 'imported'); assert.equal((await a.get(`notif:${O}:c`)).value.v, 'new-c');
  const r2 = await importApproved(a, O, bundle, { approveOverwrite: true }); assert.equal(r2.skipped.length, 3); assert.equal(r2.written.length + r2.overwritten.length, 0);
});

// ------------------------------------------------------------------ lost response after a successful commit
const lostAfterCommit = (base, matchKey, method, { alsoBreakReads = false } = {}) => { let fired = false; let broken = false; return new Proxy(base, { get: (t, p) => { if (p === method) return async (k, ...rest) => { const out = await t[p](k, ...rest); if (!fired && k === matchKey && out.ok) { fired = true; broken = alsoBreakReads; throw Object.assign(new Error('response lost'), { code: 'storage_timeout' }); } return out; }; if (p === 'get' && alsoBreakReads) return async k => { if (broken && k === matchKey) { broken = false; throw Object.assign(new Error('still down'), { code: 'storage_unavailable' }); } return t.get(k); }; return typeof t[p] === 'function' ? t[p].bind(t) : t[p]; } }); };
test('[MOCKED] lost HTTP response after a SUCCESSFUL commit: import reads back the truth and carries on', async () => {
  for (const [method, key] of [['putIfAbsent', `notif:${O}:a`], ['compareAndSet', `notif:${O}:b`]]) {
    const { a, bundle } = await fixture(); const r = await importApproved(lostAfterCommit(a, key, method), O, bundle, { approveOverwrite: true });
    assert.equal(r.status, 'imported', method); assert.equal((await a.get(key)).value.v, key.endsWith('a') ? 'new-a' : 'new-b'); const j = (await a.get(`importjournal:${O}:${r.journalId}`)).value; assert.equal(j.ops.find(o => o.key === key).recovered, true);
  }
});
test('[MOCKED] lost response AND failing read-back: op stays "intent" (unknown), recoverImport settles it from stored data, rollback then restores', async () => {
  const { a, bundle } = await fixture(); const dataBefore = await dataOnly(a); const key = `notif:${O}:b`;
  const r = await importApproved(lostAfterCommit(a, key, 'compareAndSet', { alsoBreakReads: true }), O, bundle, { approveOverwrite: true }); assert.equal(r.status, 'partial_failure'); assert.deepEqual(r.uncertain, [key]);
  const j = (await a.get(`importjournal:${O}:${r.journalId}`)).value; assert.equal(j.ops.find(o => o.key === key).state, 'intent');
  const rec = await recoverImport(a, O, r.journalId); assert.deepEqual(rec.reconciled.map(x => [x.key, x.outcome]), [[key, 'applied']]);
  const rb = await rollbackImport(a, O, r.journalId); assert.equal(rb.status, 'rolled_back'); assert.equal(await dataOnly(a), dataBefore);
});

// ------------------------------------------------------------------ crash / concurrency during ROLLBACK
async function importedFixture() { const f = await fixture(); const r = await importApproved(f.a, O, f.bundle, { approveOverwrite: true }); assert.equal(r.status, 'imported'); return { ...f, jid: r.journalId, dataBefore: null }; }
for (const point of ['rb_before_intent_persist', 'rb_after_intent_persist', 'rb_after_mutation']) test(`[MOCKED] crash during rollback at ${point}: resume completes without repeating or corrupting`, async () => {
  const f = await fixture(); const dataBefore = await dataOnly(f.a); const r = await importApproved(f.a, O, f.bundle, { approveOverwrite: true });
  await assert.rejects(rollbackImport(f.a, O, r.journalId, { hooks: crash(point, 2) }), x => x.simulatedCrash);
  await assert.rejects(rollbackImport(f.a, O, r.journalId), x => x.code === 'rollback_in_progress'); // lease still held by the (dead) first runner: nobody barges in early
  const resumed = await rollbackImport(f.a, O, r.journalId, { hooks: { now: FUTURE } }); assert.equal(resumed.status, 'rolled_back'); assert.equal(await dataOnly(f.a), dataBefore);
  const j = (await f.a.get(`importjournal:${O}:${r.journalId}`)).value; assert.equal(j.rollback.attempts, 2, 'evidence of the interrupted attempt is kept');
});
test('[MOCKED] duplicate/concurrent rollback: the second caller is refused, only one rollback mutates', async () => {
  const f = await fixture(); const r = await importApproved(f.a, O, f.bundle, { approveOverwrite: true }); let release; const gate = new Promise(res => { release = res; }); let reached;
  const entered = new Promise(res => { reached = res; });
  const first = rollbackImport(f.a, O, r.journalId, { hooks: { at: async p => { if (p === 'rb_after_intent_persist') { reached(); await gate; } } } }); await entered;
  await assert.rejects(rollbackImport(f.a, O, r.journalId), x => x.code === 'rollback_in_progress'); release(); const out = await first; assert.equal(out.status, 'rolled_back');
});
test('[MOCKED] lost response after a successful rollback commit is reconciled by reading the record', async () => {
  const f = await fixture(); const dataBefore = await dataOnly(f.a); const r = await importApproved(f.a, O, f.bundle, { approveOverwrite: true });
  const out = await rollbackImport(lostAfterCommit(f.a, `notif:${O}:b`, 'compareAndSet'), O, r.journalId); assert.equal(out.status, 'rolled_back'); assert.equal(await dataOnly(f.a), dataBefore);
  const f2 = await fixture(); const r2 = await importApproved(f2.a, O, f2.bundle, { approveOverwrite: true }); const out2 = await rollbackImport(lostAfterCommit(f2.a, `notif:${O}:c`, 'deleteIfVersion'), O, r2.journalId); assert.equal(out2.status, 'rolled_back');
});
test('[MOCKED] rollback never clobbers a record changed after the import and keeps the evidence of the incomplete rollback', async () => {
  const f = await fixture(); const r = await importApproved(f.a, O, f.bundle, { approveOverwrite: true }); const k = `notif:${O}:c`; const cur = await f.a.get(k); await f.a.compareAndSet(k, cur.version, { owner: O, v: 'edited-later' });
  const rb = await rollbackImport(f.a, O, r.journalId); assert.equal(rb.status, 'rollback_incomplete'); assert.deepEqual(rb.changedSince, [k]); assert.equal((await f.a.get(k)).value.v, 'edited-later');
  const j = (await f.a.get(`importjournal:${O}:${r.journalId}`)).value; assert.equal(j.status, 'rollback_incomplete'); assert.equal(j.rollback.ops[k].state, 'changedSince');
  await assert.rejects(rollbackImport(f.a, O, 'nope'), x => x.code === 'journal_not_found'); await assert.rejects(rollbackImport(f.a, 'someone-else', r.journalId), x => x.code === 'journal_not_found');
});
test('[MOCKED] schema-1 journals written by Phase 4.2b can still be rolled back', async () => {
  const a = new MemoryAdapter(); await a.putIfAbsent(`notif:${O}:x`, { id: 'x', event: 'completed', at: 1, readAt: null, owner: O, v: 1 }); const w = await a.putIfAbsent(`importjournal:${O}:legacy`, { status: 'complete', created: [{ key: `notif:${O}:x`, version: 1 }], overwritten: [] });
  assert.ok(w.ok); const rb = await rollbackImport(a, O, 'legacy'); assert.equal(rb.status, 'rolled_back'); assert.equal(await a.get(`notif:${O}:x`), null);
});
