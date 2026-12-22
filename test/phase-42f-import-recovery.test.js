// Phase 4.2f — interrupted-import recovery: journal listing, read-only recovery preview, confirmed rollback, honest `persisted` reporting, ownership, duplicates, faults.
// Evidence: MOCKED storage (MemoryAdapter behind a fault injector and the production guardAdapter) driven through the REAL /api/missions route and store-backup.js. NOT live Turso.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { TaskStore, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { StorageGuard, guardAdapter, QUOTA } from '../api/_lib/storage-guard.js';
import { importMetadata, rollbackImport, checksumRecords, EXPORT_SCHEMA, EXPORT_VERSION, verifyJournalStatus, listImportJournals, previewImportRecovery } from '../api/_lib/store-backup.js';
import { setSession, getSessionId } from '../api/_lib/auth.js';
import missionsRoute from '../api/missions.js';
import { FaultAdapter } from '../test-support/fault-adapter.js';
import { journalView, previewLines, outcomeView, recoveryErrorView } from '../src/lib/mission-client.js';

process.env.SESSION_SECRET = 'import-recovery-secret';
const clock = { t: 9_000_000 };
const login = () => { const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r); return r.headers['Set-Cookie'].split(';')[0]; };
const mkRes = () => ({ statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader() {} });
const mkReq = (method, body, query, cookie) => Object.assign(new EventEmitter(), { method, body, query, headers: cookie ? { cookie } : {} });
const post = async (cookie, body) => { const r = mkRes(); await missionsRoute(mkReq('POST', body, {}, cookie), r); return r; };
const get = async (cookie, query) => { const r = mkRes(); await missionsRoute(mkReq('GET', undefined, query, cookie), r); return r; };
const SECRET_MARK = 'VALUE-MUST-NEVER-LEAK-7f3a';
const mkBundle = (owner, n = 3) => { const rs = Array.from({ length: n }, (_, i) => { const id = `n${String(i + 1).padStart(3, '0')}`; return { key: `notif:${owner}:${id}`, value: { id, event: 'completed', at: 1, readAt: null, owner, i, note: SECRET_MARK }, version: 1 }; }); return { schema: EXPORT_SCHEMA, schemaVersion: EXPORT_VERSION, owner, count: rs.length, sha256: checksumRecords(rs), records: rs }; };
const crashAt = (point, nth) => { let n = 0; return { now: () => Date.now() - 3_600_000, /* lease already expired = "a new instance, much later" */ at: async p => { if (p === point && ++n === nth) throw Object.assign(new Error('simulated process death'), { simulatedCrash: true }); } }; };
function rig() {
  const fa = new FaultAdapter(); const guard = new StorageGuard({ now: () => clock.t, probeCooldownMs: 1000 }); setTaskStoreForTests(new TaskStore(guardAdapter(fa, guard)));
  const cookie = login(); const owner = getSessionId({ headers: { cookie } });
  /** Make an import that a "previous process" abandoned. Done on the raw store (not through the guard) exactly like a dead process would have. */
  const interrupt = async (point = 'after_mutation', nth = 2, n = 3) => { const b = mkBundle(owner, n); await assert.rejects(importMetadata(fa.base, owner, b, { hooks: crashAt(point, nth) }), x => x.simulatedCrash === true); return b; };
  const snap = async () => JSON.stringify((await fa.base.list('', 100000, { after: '' })).map(r => [r.key, r.value, r.version]));
  const journals = async (ck = cookie) => (await get(ck, { storage_journals: '1' })).data;
  return { fa, guard, cookie, owner, interrupt, snap, journals };
}

test('[MOCKED] no interrupted imports: empty list, no false alarm', async () => {
  const c = rig(); const r = await get(c.cookie, { storage_journals: '1' }); assert.equal(r.statusCode, 200); assert.deepEqual(r.data.journals, []); assert.equal(r.data.interruptedCount, 0); assert.equal(r.data.atomic, false);
});

test('[MOCKED] one interrupted import: real journal state is shown, preview is READ-ONLY and predicts from stored records, no record VALUES or raw owner ids leak', async () => {
  const c = rig(); await c.interrupt('after_mutation', 2); const list = await c.journals(); assert.equal(list.journals.length, 1); assert.equal(list.interruptedCount, 1);
  const j = list.journals[0]; assert.equal(j.status, 'applying'); assert.equal(j.interrupted, true); assert.equal(j.importRunning, false); assert.equal(j.ops.confirmed, 1); assert.equal(j.ops.intent, 1); assert.equal(j.ops.planned, 1); assert.equal(j.canRecover, true); assert.equal(j.canRollback, true);
  const before = await c.snap(); const pv = await post(c.cookie, { action: 'storage_import_recover_preview', journalId: j.journalId }); assert.equal(pv.statusCode, 200, JSON.stringify(pv.data)); const p = pv.data.preview;
  assert.equal(p.readOnly, true); assert.equal(p.atomic, false); assert.deepEqual(p.recover.ops.map(o => o.predicted), ['applied'], 'op 2 was written before the crash: the preview learns that from the record, not from memory'); assert.equal(p.rollback.wouldRemove.total, 2, 'the two applied records would be removed');
  assert.equal(await c.snap(), before, 'preview mutated nothing — not even the journal'); const text = JSON.stringify([list, pv.data]); assert.ok(!text.includes(SECRET_MARK), 'no record values'); assert.ok(!text.includes(c.owner), 'owner id is masked in key labels'); assert.match(text, /‹you›/);
});

test('[MOCKED] recovery success: reconcile settles the journal from stored data, reports persisted:true (re-read), is idempotent on a duplicate request, and user data is untouched', async () => {
  const c = rig(); await c.interrupt('after_mutation', 2); const id = (await c.journals()).journals[0].journalId; const dataBefore = JSON.stringify((await c.fa.base.list('notif:', 100)).map(r => [r.key, r.value]));
  const r1 = await post(c.cookie, { action: 'storage_import_recover', journalId: id }); assert.equal(r1.statusCode, 200, JSON.stringify(r1.data)); const res = r1.data.result; assert.equal(res.status, 'interrupted'); assert.equal(res.persisted, true); assert.equal(res.atomic, false); assert.equal(res.reconciled.length, 1); assert.equal(res.reconciled[0].to, 'confirmed');
  assert.equal(JSON.stringify((await c.fa.base.list('notif:', 100)).map(r => [r.key, r.value])), dataBefore, 'recover never changes user data');
  const r2 = await post(c.cookie, { action: 'storage_import_recover', journalId: id }); assert.equal(r2.statusCode, 200); assert.deepEqual(r2.data.result.reconciled, [], 'duplicate click: nothing reconciled twice'); assert.equal(r2.data.result.persisted, true);
  const dup = await Promise.allSettled([post(c.cookie, { action: 'storage_import_recover', journalId: id }), post(c.cookie, { action: 'storage_import_recover', journalId: id })]); assert.ok(dup.every(x => x.status === 'fulfilled' && [200, 409].includes(x.value.statusCode)), 'simultaneous recovers: both settle safely (200 or a 409 journal_conflict)');
  const after = (await c.journals()).journals[0]; assert.equal(after.status, 'interrupted', 'reload shows the stored result'); assert.equal(after.ops.intent, 0); assert.equal(after.canRecover, false);
});

test('[MOCKED] ambiguous import: an unknown-outcome record that CHANGED since is a conflict → needs attention, never guessed, and rollback leaves it alone', async () => {
  const c = rig(); const b = await c.interrupt('after_intent_persist', 2); const op2 = b.records[1].key; // op 2 intent persisted, write never happened
  await c.fa.base.putIfAbsent(op2, { owner: c.owner, competing: true }); // someone else created that record in the meantime
  const id = (await c.journals()).journals[0].journalId; const pv = (await post(c.cookie, { action: 'storage_import_recover_preview', journalId: id })).data.preview; assert.equal(pv.recover.predictedConflicts, 1); assert.equal(pv.needsAttention, true);
  const rc = (await post(c.cookie, { action: 'storage_import_recover', journalId: id })).data.result; assert.deepEqual(rc.reconciled.map(x => x.to), ['conflict']); assert.equal(rc.persisted, true); assert.ok((await c.journals()).journals[0].needsAttention);
  const rb = await post(c.cookie, { action: 'storage_import_rollback', journalId: id, confirm: true }); assert.equal(rb.statusCode, 200, JSON.stringify(rb.data)); assert.equal(rb.data.result.removed.length, 1, 'only op 1 (ours) is removed'); assert.deepEqual((await c.fa.base.get(op2)).value, { owner: c.owner, competing: true }, "the other writer's data is preserved");
});

test('[MOCKED] rollback: needs explicit confirm; with confirm it is applied, reports persisted:true and atomic:false; a second request is an idempotent no-op; changed-since records are never clobbered', async () => {
  const c = rig(); const b = await c.interrupt('after_mutation', 2); const id = (await c.journals()).journals[0].journalId; await post(c.cookie, { action: 'storage_import_recover', journalId: id });
  const no = await post(c.cookie, { action: 'storage_import_rollback', journalId: id }); assert.equal(no.statusCode, 400); assert.equal(no.data.code, 'confirmation_required'); assert.ok(await c.fa.base.get(b.records[0].key), 'nothing removed without confirmation');
  await c.fa.base.compareAndSet(b.records[1].key, (await c.fa.base.get(b.records[1].key)).version, { owner: c.owner, edited: 'by user after import' }); // changed since
  const rb = await post(c.cookie, { action: 'storage_import_rollback', journalId: id, confirm: true }); assert.equal(rb.statusCode, 200, JSON.stringify(rb.data)); const r = rb.data.result;
  assert.equal(r.persisted, true); assert.equal(r.atomic, false); assert.equal(r.removed.length, 1); assert.equal(r.changedSince.length, 1); assert.equal(r.status, 'rollback_incomplete', 'a record was left untouched, so the rollback is honestly incomplete'); assert.equal(await c.fa.base.get(b.records[0].key), null);
  assert.deepEqual((await c.fa.base.get(b.records[1].key)).value, { owner: c.owner, edited: 'by user after import' });
  const again = await post(c.cookie, { action: 'storage_import_rollback', journalId: id, confirm: true }); assert.equal(again.statusCode, 200); assert.equal(again.data.result.removed.length, 1, 'finished steps are not repeated; the already-removed record is still reported once'); assert.equal((await c.journals()).journals[0].needsAttention, true);
  const jv = journalView((await c.journals()).journals[0]); assert.equal(jv.tone, 'bad'); assert.match(jv.text, /not touched/i); assert.doesNotMatch(jv.text, /atomic/i);
});

test('[MOCKED] clean rollback of a completed import ends as rolled_back; a duplicate request returns alreadyRolledBack and removes nothing more', async () => {
  const c = rig(); const b = mkBundle(c.owner, 2); const imp = await importMetadata(c.fa.base, c.owner, b); assert.equal(imp.status, 'imported'); const id = imp.journalId;
  const lj = (await c.journals()).journals[0]; assert.equal(lj.status, 'complete'); assert.equal(lj.interrupted, false); assert.equal(lj.canRollback, true); assert.equal((await c.journals()).interruptedCount, 0);
  const rb = (await post(c.cookie, { action: 'storage_import_rollback', journalId: id, confirm: true })).data.result; assert.equal(rb.status, 'rolled_back'); assert.equal(rb.persisted, true); assert.equal(rb.removed.length, 2);
  const dup = (await post(c.cookie, { action: 'storage_import_rollback', journalId: id, confirm: true })).data.result; assert.equal(dup.alreadyRolledBack, true); assert.equal((await c.journals()).journals[0].canRollback, false);
});

test('[MOCKED] ownership: another session sees no journals and cannot preview/recover/roll back this one; no session = 401; malformed ids are rejected', async () => {
  const c = rig(); await c.interrupt('after_mutation', 2); const id = (await c.journals()).journals[0].journalId; const other = login(); const before = await c.snap();
  assert.deepEqual((await c.journals(other)).journals, []);
  for (const b of [{ action: 'storage_import_recover_preview', journalId: id }, { action: 'storage_import_recover', journalId: id }, { action: 'storage_import_rollback', journalId: id, confirm: true }]) { const r = await post(other, b); assert.equal(r.statusCode, 404, `${b.action}: ${JSON.stringify(r.data)}`); assert.equal(r.data.code, 'journal_not_found'); }
  assert.equal(await c.snap(), before, 'the other session changed nothing');
  assert.equal((await post(null, { action: 'storage_import_recover', journalId: id })).statusCode, 401);
  for (const bad of ['../x', 'a:b', '', 'x'.repeat(81), 12, null]) { const r = await post(c.cookie, { action: 'storage_import_recover_preview', journalId: bad }); assert.equal(r.statusCode, 400, String(bad)); assert.equal(r.data.code, 'invalid_journal_id'); }
});

test('[MOCKED] persistence failure on recover: the API returns an error (never success), stored journal unchanged on a plain failure; on a LOST response the write is visible after reload and a retry is safe', async () => {
  const c = rig(); await c.interrupt('after_mutation', 2); const id = (await c.journals()).journals[0].journalId; const JK = /^importjournal:/;
  c.fa.block('storage_timeout', ['compareAndSet'], JK, { times: 1 }); const f1 = await post(c.cookie, { action: 'storage_import_recover', journalId: id }); assert.ok(f1.statusCode >= 400); assert.equal(f1.data.result, undefined); c.fa.clear();
  assert.equal((await c.journals()).journals[0].status, 'applying', 'journal unchanged'); assert.equal(c.guard.halted, false, 'a timeout is not quota');
  c.fa.block('storage_timeout', ['compareAndSet'], JK, { applyThenFail: true, times: 1 }); const f2 = await post(c.cookie, { action: 'storage_import_recover', journalId: id }); assert.ok(f2.statusCode >= 400); assert.equal(f2.data.result, undefined, 'no success claimed on a lost response'); c.fa.clear();
  assert.equal((await c.journals()).journals[0].status, 'interrupted', 'reload shows what really happened'); const retry = await post(c.cookie, { action: 'storage_import_recover', journalId: id }); assert.equal(retry.statusCode, 200); assert.deepEqual(retry.data.result.reconciled, [], 'retry does not redo the reconcile');
});

test('[MOCKED] rollback whose FINAL journal save is lost: the result carries persisted:false so the UI cannot claim success; reload shows the stored truth', async () => {
  const c = rig(); const imp = await importMetadata(c.fa.base, c.owner, mkBundle(c.owner, 1)); const JK = /^importjournal:/;
  c.fa.block('storage_timeout', ['compareAndSet'], JK, { skip: 3 }); // lease, rb_intent, post-mutation saves succeed; the final status save fails (rollbackImport swallows it by design)
  const rb = await post(c.cookie, { action: 'storage_import_rollback', journalId: imp.journalId, confirm: true }); c.fa.clear(); assert.equal(rb.statusCode, 200, JSON.stringify(rb.data)); assert.equal(rb.data.result.persisted, false, 'reported status is NOT what is stored');
  const ov = outcomeView('rollback', rb.data.result); assert.equal(ov.persisted, false); assert.match(ov.text, /NOT confirmed/); assert.doesNotMatch(ov.text, /Saved:/);
  const stored = (await c.journals()).journals[0]; assert.notEqual(stored.status, 'rolled_back'); assert.equal(stored.rollback.running, true, 'the lease from the lost save still looks live, and the list says so');
  const again = await post(c.cookie, { action: 'storage_import_rollback', journalId: imp.journalId, confirm: true }); assert.equal(again.statusCode, 409); assert.equal(again.data.code, 'rollback_in_progress');
  const later = await rollbackImport(c.fa.base, c.owner, imp.journalId, { hooks: { now: () => Date.now() + 3_600_000 } }); assert.equal(later.status, 'rolled_back', 'a later instance resumes after the lease expires; finished steps are not repeated');
  assert.equal((await c.journals()).journals[0].status, 'rolled_back');
});

test('[MOCKED] quota during recovery: classified 503 storage_quota_exhausted (no false success); after storage recovers the same action works', async () => {
  const c = rig(); await c.interrupt('after_mutation', 2); const id = (await c.journals()).journals[0].journalId; c.fa.block(QUOTA, ['compareAndSet'], /^importjournal:/);
  const r = await post(c.cookie, { action: 'storage_import_recover', journalId: id }); assert.equal(r.statusCode, 503, JSON.stringify(r.data)); assert.equal(r.data.code, 'storage_quota_exhausted'); assert.equal(r.data.result, undefined);
  assert.match(recoveryErrorView({ code: r.data.code, status: 503 }).text, /free-plan limit/); c.fa.clear(); clock.t += 5000;
  const ok = await post(c.cookie, { action: 'storage_import_recover', journalId: id }); assert.equal(ok.statusCode, 200, JSON.stringify(ok.data)); assert.equal(ok.data.result.persisted, true);
});

test('[MOCKED] import still running (live lease): recovery and rollback are refused and the list says so', async () => {
  const c = rig(); const b = mkBundle(c.owner, 3); let n = 0; await assert.rejects(importMetadata(c.fa.base, c.owner, b, { hooks: { at: async p => { if (p === 'after_mutation' && ++n === 2) throw Object.assign(new Error('x'), { simulatedCrash: true }); } } }), x => x.simulatedCrash); // real clock: lease is live
  const j = (await c.journals()).journals[0]; assert.equal(j.importRunning, true); assert.equal(j.canRecover, false); assert.equal(j.canRollback, false);
  const rc = await post(c.cookie, { action: 'storage_import_recover', journalId: j.journalId }); assert.equal(rc.statusCode, 409); assert.equal(rc.data.code, 'import_in_progress'); const rb = await post(c.cookie, { action: 'storage_import_rollback', journalId: j.journalId, confirm: true }); assert.equal(rb.statusCode, 409);
  assert.equal(journalView(j).canRecover, false); assert.match(journalView(j).title, /still running/i);
});

test('verifyJournalStatus: true when stored status matches, false when not, null when the journal cannot be re-read', async () => {
  const mk = get => ({ get }); assert.equal(await verifyJournalStatus(mk(async () => ({ value: { status: 'rolled_back' } })), 'o', 'j', 'rolled_back'), true); assert.equal(await verifyJournalStatus(mk(async () => ({ value: { status: 'applying' } })), 'o', 'j', 'rolled_back'), false);
  assert.equal(await verifyJournalStatus(mk(async () => null), 'o', 'j', 'x'), false); assert.equal(await verifyJournalStatus(mk(async () => { throw new Error('down'); }), 'o', 'j', 'x'), null);
  void listImportJournals; void previewImportRecovery;
});

test('view-model wording: states map to the real journal model; outcomes never claim more than the stored journal shows; nothing is called atomic', () => {
  const base = { journalId: 'abcdef123456-9f8e7d6c', startedAt: 1_700_000_000_000, ops: { confirmed: 2, intent: 1, planned: 0, conflict: 0, skippedIdentical: 1 }, rollback: null, interrupted: true, needsAttention: false, canRecover: true, canRollback: true };
  assert.match(journalView({ ...base, status: 'applying' }).title, /outcome unknown/); assert.equal(journalView({ ...base, status: 'applying' }).tone, 'bad'); assert.match(journalView({ ...base, status: 'interrupted' }).title, /reconciled/); assert.match(journalView({ ...base, status: 'failed', error: 'conflict' }).text, /conflict/);
  assert.equal(journalView({ ...base, status: 'complete', interrupted: false }).tone, 'ok'); assert.equal(journalView({ ...base, status: 'rolled_back', interrupted: false, canRollback: false }).canRollback, false); assert.equal(journalView({ ...base, status: 'applying', importRunning: true }).canRecover, false);
  assert.equal(journalView({ ...base, status: 'interrupted', needsAttention: true }).tone, 'bad'); assert.equal(journalView({ ...base, status: 'mystery' }).title.startsWith('Import journal'), true);
  for (const st of ['applying', 'interrupted', 'failed', 'complete', 'rolled_back', 'rollback_incomplete']) assert.ok(!/\batomic(ally)?\b/i.test(journalView({ ...base, status: st, rollback: { changedSince: 1, unsupported: 0 } }).text), st);
  assert.match(outcomeView('recover', { status: 'interrupted', reconciled: [{}], pending: [], persisted: true }).text, /Saved/); assert.match(outcomeView('recover', { status: 'interrupted', reconciled: [], persisted: null }).text, /Could not re-read/);
  const lines = previewLines('rollback', { rollback: { wouldRestore: { total: 0, items: [] }, wouldRemove: { total: 2, items: ['notif:‹you›:n001', 'notif:‹you›:n002'] }, leaveChanged: { total: 1, items: ['notif:‹you›:n003'] } } }).join(' '); assert.match(lines, /NOT atomic/); assert.match(lines, /remove records this import created: 2/);
  assert.match(previewLines('recover', { recover: { ops: [{ predicted: 'applied' }, { predicted: 'conflict' }] } }).join(' '), /does not change your data/);
});
