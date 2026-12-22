// Phase 4.2d — remaining backup/restore fault boundaries + export completeness. ALL MOCKED (in-memory adapters, deterministic hooks). NOT a live database test.
// Adds: crash BEFORE intent persistence, crash DURING RECOVERY, a concurrent user edit inside the crash window, a silently dropped export page (independent count), corrupt record, ownership.
import { importApproved } from '../test-support/import-approval.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { exportMetadata, importMetadata, rollbackImport, recoverImport, recoverAllImports, checksumRecords, EXPORT_SCHEMA, EXPORT_VERSION } from '../api/_lib/store-backup.js';

const O = 'owner-1'; const pad = n => String(n).padStart(6, '0');
const mkBundle = (records, owner = O) => { const rs = records.map(r => ({ key: r.key, value: r.value, version: 1 })).sort((x, y) => (x.key < y.key ? -1 : 1)); return { schema: EXPORT_SCHEMA, schemaVersion: EXPORT_VERSION, owner, count: rs.length, sha256: checksumRecords(rs), records: rs }; };
const crash = (point, nth = 1) => { let n = 0; return { at: async p => { if (p === point && ++n === nth) throw Object.assign(new Error('simulated process death'), { simulatedCrash: true }); } }; };
const FUTURE = () => Date.now() + 10 * 60_000;
const data = async a => JSON.stringify((await a.list('notif:', 10000, { after: '' })).map(r => [r.key, r.value]));
async function fixture() { const a = new MemoryAdapter(); await a.putIfAbsent(`notif:${O}:b`, { id: 'b', event: 'completed', at: 1, readAt: null, owner: O, v: 'old-b' }); await a.putIfAbsent(`notif:${O}:d`, { id: 'd', event: 'completed', at: 1, readAt: null, owner: O, v: 'old-d' });
  const recs = [{ key: `notif:${O}:a`, value: { id: 'a', event: 'completed', at: 1, readAt: null, owner: O, v: 'new-a' } }, { key: `notif:${O}:b`, value: { id: 'b', event: 'completed', at: 1, readAt: null, owner: O, v: 'new-b' } }, { key: `notif:${O}:c`, value: { id: 'c', event: 'completed', at: 1, readAt: null, owner: O, v: 'new-c' } }, { key: `notif:${O}:d`, value: { id: 'd', event: 'completed', at: 1, readAt: null, owner: O, v: 'new-d' } }]; return { a, bundle: mkBundle(recs), before: await data(a) }; }

test('[MOCKED] boundary: crash BEFORE the intent is persisted — no mutation happened for that op; recovery marks it not applied; rollback restores the exact prior state', async () => {
  const { a, bundle, before } = await fixture(); await assert.rejects(importApproved(a, O, bundle, { approveOverwrite: true, hooks: crash('before_intent_persist', 2) }), x => x.simulatedCrash);
  const [j] = await a.list(`importjournal:${O}:`, 5); const states = j.value.ops.map(o => o.state); assert.equal(states.filter(s => s === 'confirmed').length, 1, 'only the first op was confirmed'); assert.ok(!states.includes('intent'), 'the second op never reached intent');
  const jid = j.key.split(':')[2]; const sweep = await recoverAllImports(a, O, { hooks: { now: FUTURE } }); assert.equal(sweep[0].status, 'interrupted'); const rb = await rollbackImport(a, O, jid, { hooks: { now: FUTURE } }); assert.equal(rb.status, 'rolled_back'); assert.equal(await data(a), before);
});
test('[MOCKED] boundary: crash DURING RECOVERY itself — recovery writes no user data, can be repeated, and converges to the same settled state', async () => {
  const { a, bundle, before } = await fixture(); await assert.rejects(importApproved(a, O, bundle, { approveOverwrite: true, hooks: crash('after_mutation', 2) }), x => x.simulatedCrash);
  const [j] = await a.list(`importjournal:${O}:`, 5); const jid = j.key.split(':')[2]; const afterCrashData = await data(a);
  let died = false; const dying = new Proxy(a, { get: (t, p) => p === 'compareAndSet' ? async (k, v, val) => { if (!died && k.startsWith('importjournal:')) { died = true; throw Object.assign(new Error('simulated process death'), { simulatedCrash: true }); } return t.compareAndSet(k, v, val); } : (typeof t[p] === 'function' ? t[p].bind(t) : t[p]) });
  await assert.rejects(recoverImport(dying, O, jid, { hooks: { now: FUTURE } }), x => x.simulatedCrash); assert.equal(await data(a), afterCrashData, 'recovery never mutates user records');
  const again = await recoverImport(a, O, jid, { hooks: { now: FUTURE } }); assert.equal(again.status, 'interrupted'); assert.equal(again.reconciled.find(r => r.from === 'intent').outcome, 'applied', 'settled from the stored record, not from memory');
  const twice = await recoverImport(a, O, jid, { hooks: { now: FUTURE } }); assert.deepEqual(twice.reconciled, [], 'idempotent'); const rb = await rollbackImport(a, O, jid, { hooks: { now: FUTURE } }); assert.equal(rb.status, 'rolled_back'); assert.equal(await data(a), before);
});
test('[MOCKED] a concurrent USER edit inside the crash window is never overwritten by recovery or rollback and is reported precisely', async () => {
  const { a, bundle } = await fixture(); await assert.rejects(importApproved(a, O, bundle, { approveOverwrite: true, hooks: crash('after_mutation', 3) }), x => x.simulatedCrash); // op 3 mutated, unconfirmed
  const [j] = await a.list(`importjournal:${O}:`, 5); const jid = j.key.split(':')[2]; const intentKey = j.value.ops.find(o => o.state === 'intent').key; const cur = await a.get(intentKey); await a.compareAndSet(intentKey, cur.version, { owner: O, v: 'USER-EDIT' });
  const rec = await recoverImport(a, O, jid, { hooks: { now: FUTURE } }); assert.equal(rec.reconciled[0].outcome, 'conflict'); const rb = await rollbackImport(a, O, jid, { hooks: { now: FUTURE } });
  assert.equal((await a.get(intentKey)).value.v, 'USER-EDIT', 'the user\'s newer data survives'); assert.ok(!rb.restored.includes(intentKey) && !rb.removed.includes(intentKey), 'and is not reported as restored');
});
test('[MOCKED] a brand-new application instance (fresh sweep) settles an abandoned import and an abandoned rollback from stored data only', async () => {
  const { a, bundle, before } = await fixture(); await assert.rejects(importApproved(a, O, bundle, { approveOverwrite: true, hooks: crash('after_confirm', 2) }), x => x.simulatedCrash);
  const sweep1 = await recoverAllImports(a, O, { hooks: { now: FUTURE } }); assert.equal(sweep1[0].status, 'interrupted'); const jid = sweep1[0].journalId;
  await assert.rejects(rollbackImport(a, O, jid, { hooks: { ...crash('rb_after_mutation', 2), now: Date.now } }), x => x.simulatedCrash); const sweep2 = await recoverAllImports(a, O, { hooks: { now: FUTURE } }); assert.equal(sweep2[0].status, 'rollback_resumable');
  assert.equal((await rollbackImport(a, O, jid, { hooks: { now: FUTURE } })).status, 'rolled_back'); assert.equal(await data(a), before);
});

// ---- export completeness
const seed = async (a, n, owner = O) => { for (let i = 0; i < n; i++) await a.putIfAbsent(`notif:${owner}:n${pad(i)}`, { owner, i }); };
test('[MOCKED] export: a backend that SILENTLY DROPS a middle page is detected by the independent count (a valid-looking cursor continuation is not proof of completeness)', async () => {
  const a = new MemoryAdapter(); await seed(a, 35); let calls = 0;
  const dropping = new Proxy(a, { get: (t, p) => p === 'list' ? async (pre, lim, o) => { const r = await t.list(pre, lim, o); if (pre === 'notif:' && ++calls === 2) { const next = await t.list(pre, lim, { after: r[r.length - 1].key }); return next.length ? t.list(pre, lim, { after: next[next.length - 1].key }) : r; } return r; } : (typeof t[p] === 'function' ? t[p].bind(t) : t[p]) });
  await assert.rejects(exportMetadata(dropping, O, { pageSize: 10 }), x => x.code === 'export_incomplete' && /Independent count/.test(x.message));
  const good = await exportMetadata(a, O, { pageSize: 10 }); assert.equal(good.count, 35); assert.equal(good.completeness.independentCountVerified, true);
});
test('[MOCKED] export: concurrent modification — a record inserted BEHIND the cursor is caught by the independent count (never a quietly stale backup); one inserted AHEAD is simply included (export is not a point-in-time snapshot)', async () => {
  const racer = async (key) => { const a = new MemoryAdapter(); await seed(a, 30); let calls = 0; return { a, wrapped: new Proxy(a, { get: (t, p) => p === 'list' ? async (pre, lim, o) => { const r = await t.list(pre, lim, o); if (pre === 'notif:' && ++calls === 2) await t.putIfAbsent(key, { owner: O, late: true }); return r; } : (typeof t[p] === 'function' ? t[p].bind(t) : t[p]) }) }; };
  const behind = await racer(`notif:${O}:a-behind-cursor`); await assert.rejects(exportMetadata(behind.wrapped, O, { pageSize: 10 }), x => x.code === 'export_incomplete');
  const ahead = await racer(`notif:${O}:zzzz-ahead-of-cursor`); const b = await exportMetadata(ahead.wrapped, O, { pageSize: 10 }); assert.equal(b.count, 31); assert.ok(b.records.some(r => r.key.endsWith('zzzz-ahead-of-cursor')));
});
test('[MOCKED] export: a corrupt stored record or a pagination failure rejects the whole export; foreign owners\' records are excluded and a foreign bundle is refused on import', async () => {
  const a = new MemoryAdapter(); await seed(a, 12); await seed(a, 7, 'other-owner');
  const corrupt = new Proxy(a, { get: (t, p) => p === 'list' ? async (pre, lim, o) => { if (pre === 'notif:' && o?.after) throw Object.assign(new Error('bad row'), { code: 'storage_corrupt_record' }); return t.list(pre, lim, o); } : (typeof t[p] === 'function' ? t[p].bind(t) : t[p]) });
  await assert.rejects(exportMetadata(corrupt, O, { pageSize: 5 }), x => x.code === 'storage_corrupt_record');
  const b = await exportMetadata(a, O); assert.equal(b.count, 12); assert.ok(b.records.every(r => r.key.includes(`:${O}:`)));
  const r = await importApproved(new MemoryAdapter(), 'other-owner', b, {}); assert.equal(r.status, 'rejected'); assert.ok(r.problems.includes('owner_mismatch'));
});
