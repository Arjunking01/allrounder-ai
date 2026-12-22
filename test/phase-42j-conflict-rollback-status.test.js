// Phase 4.2j: pins the DOCUMENTED rollback status semantics for the two kinds of "someone else changed it" (MOCKED, in-memory adapter).
//  A) op still in `intent`/unprovable at crash time and the record now differs -> op is classified `conflict` ("never provably applied by this
//     import"): rollback skips it, the journal may end `rolled_back`, BUT needsAttention stays true and the other writer's data is preserved.
//  B) op was `confirmed` (the import provably wrote it) and the record changed afterwards -> `changedSince`: journal ends `rollback_incomplete`.
// This replaces the earlier browser-QA clause that demanded a non-"rolled back" status in case A, which the state machine never promised.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { importMetadata, rollbackImport, recoverImport, listImportJournals, checksumRecords, EXPORT_SCHEMA, EXPORT_VERSION } from '../api/_lib/store-backup.js';

const O = 'owner-1';
const mk = recs => { const rs = recs.map(r => ({ key: r.key, value: r.value, version: 1 })).sort((x, y) => (x.key < y.key ? -1 : 1)); return { schema: EXPORT_SCHEMA, schemaVersion: EXPORT_VERSION, owner: O, count: rs.length, sha256: checksumRecords(rs), records: rs }; };
const nval = (k, v) => ({ id: k, event: 'completed', at: 1, readAt: null, owner: O, v }); const bundle = () => mk(['a', 'b', 'c'].map(k => ({ key: `notif:${O}:${k}`, value: nval(k, `new-${k}`) })));
const crash = (point, nth) => { let n = 0; return { at: async p => { if (p === point && ++n === nth) throw Object.assign(new Error('simulated process death'), { simulatedCrash: true }); } }; };
const FUTURE = () => Date.now() + 10 * 60_000;

test('[MOCKED] A: unprovable op + differing record -> conflict; rollback never touches it; journal flags needsAttention even if status is rolled_back', async () => {
  const a = new MemoryAdapter();
  await assert.rejects(importMetadata(a, O, bundle(), { hooks: crash('after_mutation', 2) }), x => x.simulatedCrash); // op 2 mutated, unconfirmed
  const [j] = await a.list(`importjournal:${O}:`, 5); const jid = j.key.split(':')[2];
  const k = j.value.ops.find(o => o.state === 'intent').key; const cur = await a.get(k);
  await a.compareAndSet(k, cur.version, { owner: O, v: 'CHANGED BY ANOTHER WRITER' });
  const rc = await recoverImport(a, O, jid, { hooks: { now: FUTURE } }); assert.equal(rc.reconciled[0].outcome, 'conflict');
  const rb = await rollbackImport(a, O, jid, { hooks: { now: FUTURE } });
  assert.deepEqual((await a.get(k)).value, { owner: O, v: 'CHANGED BY ANOTHER WRITER' }, 'other writer data preserved');
  assert.ok(!rb.restored.includes(k) && !rb.removed.includes(k) && !rb.changedSince.includes(k));
  assert.equal(rb.status, 'rolled_back', 'documented: a conflict op is "not ours to undo", so it does not block rolled_back');
  const lj = (await listImportJournals(a, O)).journals.find(x => x.journalId === jid);
  assert.equal(lj.needsAttention, true, 'the conflict must still be surfaced, never reported as clean'); assert.equal(lj.ops.conflict, 1);
  assert.equal((await rollbackImport(a, O, jid)).alreadyRolledBack, true, 'idempotent');
});

test('[MOCKED] B: provably-written (confirmed) record changed afterwards -> changedSince; journal ends rollback_incomplete and data is preserved', async () => {
  const a = new MemoryAdapter();
  const r = await importMetadata(a, O, bundle()); assert.equal(r.status, 'imported'); const jid = r.journalId;
  const k = `notif:${O}:b`; const cur = await a.get(k); await a.compareAndSet(k, cur.version, nval('b', 'USER-EDIT'));
  const rb = await rollbackImport(a, O, jid);
  assert.equal(rb.status, 'rollback_incomplete'); assert.deepEqual(rb.changedSince, [k]); assert.equal(rb.removed.length, 2);
  assert.deepEqual((await a.get(k)).value, nval('b', 'USER-EDIT'));
  assert.equal((await listImportJournals(a, O)).journals.find(x => x.journalId === jid).needsAttention, true);
});
