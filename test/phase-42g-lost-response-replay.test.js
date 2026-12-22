// Phase 4.2g — LOST RESPONSE + transport replay. Diagnosis (see docs/PHASE-4.2G-REPORT.md): Chromium silently re-sends a POST whose connection dropped before any response byte.
// So a lost response means the SAME request reaches the server again. Invariant proven here through the REAL /api/missions route: replay is idempotent, no duplicate effects, ownership holds, UI model never claims more than the stored journal.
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

test('[MOCKED] rollback response lost, identical request replayed by the transport: replay is an idempotent no-op; storage snapshot and journal evidence are unchanged', async () => {
  const c = rig(); const b = mkBundle(c.owner, 3); const imp = await importMetadata(c.fa.base, c.owner, b); const id = imp.journalId; const req = { action: 'storage_import_rollback', journalId: id, confirm: true };
  await post(c.cookie, req); /* attempt 1 executed server-side; its response is "lost" (discarded) */
  const after1 = await c.snap(); const j1 = JSON.stringify((await c.fa.base.get(`importjournal:${c.owner}:${id}`)).value);
  const replay = await post(c.cookie, req); assert.equal(replay.statusCode, 200); assert.equal(replay.data.result.alreadyRolledBack, true); assert.equal(replay.data.result.persisted, true); assert.equal(replay.data.result.status, 'rolled_back');
  assert.equal(await c.snap(), after1, 'no storage mutation from the replay'); assert.equal(JSON.stringify((await c.fa.base.get(`importjournal:${c.owner}:${id}`)).value), j1, 'journal (audit evidence) byte-identical: no duplicate rollback record');
  for (const r of b.records) assert.equal(await c.fa.base.get(r.key), null);
  const o = outcomeView ? outcomeView('storage_import_rollback', replay.data.result) : null; if (o) assert.doesNotMatch(JSON.stringify(o), /atomic(?!:? false)/i);
});
test('[MOCKED] recover response lost and replayed: second request settles identically (no duplicate writes, persisted:true)', async () => {
  const c = rig(); await c.interrupt('after_mutation', 2); const id = (await c.journals()).journals[0].journalId; const req = { action: 'storage_import_recover', journalId: id };
  const first = await post(c.cookie, req); assert.equal(first.statusCode, 200, JSON.stringify(first.data)); const content = async () => JSON.stringify((await c.fa.base.list('', 100000, { after: '' })).map(r => [r.key, r.value, r.key.startsWith('importjournal:') ? 0 : r.version])); /* journal version may bump on an unchanged re-save; its CONTENT and every user record (value+version) must not change */ const snap1 = await content(); const replay = await post(c.cookie, req); assert.equal(replay.statusCode, 200);
  assert.equal(replay.data.result.persisted, true); assert.equal(await content(), snap1, 'replayed recovery changed no content and no user record'); assert.equal(replay.data.result.status, first.data.result.status);
});
test('[MOCKED] a replay racing the original (both in flight) removes each record exactly once and leaves one consistent journal', async () => {
  const c = rig(); const b = mkBundle(c.owner, 4); const id = (await importMetadata(c.fa.base, c.owner, b)).journalId; const req = { action: 'storage_import_rollback', journalId: id, confirm: true };
  const [r1, r2] = await Promise.all([post(c.cookie, req), post(c.cookie, req)]); for (const r of [r1, r2]) assert.ok([200, 409].includes(r.statusCode), `unexpected ${r.statusCode} ${JSON.stringify(r.data)}`);
  const settle = await post(c.cookie, req); assert.equal(settle.statusCode, 200); assert.equal(settle.data.result.status, 'rolled_back'); assert.equal(settle.data.result.persisted, true);
  const removedTotal = [r1, r2].filter(r => r.statusCode === 200).map(r => r.data.result.removed?.length || 0); assert.ok(removedTotal.reduce((a, n) => a + n, 0) <= 4, 'never more removals than records');
  for (const r of b.records) assert.equal(await c.fa.base.get(r.key), null); assert.equal((await c.journals()).journals[0].canRollback, false);
});
test('[MOCKED] replay by ANOTHER session after a lost response is still refused (ownership is re-checked on every request)', async () => {
  const c = rig(); const id = (await importMetadata(c.fa.base, c.owner, mkBundle(c.owner, 2))).journalId; const req = { action: 'storage_import_rollback', journalId: id, confirm: true }; await post(c.cookie, req);
  const other = login(); const x = await post(other, req); assert.ok([403, 404].includes(x.statusCode), `got ${x.statusCode}`); assert.equal((await post(c.cookie, req)).data.result.alreadyRolledBack, true);
});
test('[MOCKED] lost response + storage failure on the replay: error, never a false success; stored truth visible after recovery', async () => {
  const c = rig(); const id = (await importMetadata(c.fa.base, c.owner, mkBundle(c.owner, 2))).journalId; const req = { action: 'storage_import_rollback', journalId: id, confirm: true }; await post(c.cookie, req);
  c.fa.block('storage_unavailable'); const bad = await post(c.cookie, req); assert.ok(bad.statusCode >= 500, `got ${bad.statusCode}`); assert.ok(!(bad.data && bad.data.result), 'no result object (no success claim)');
  c.fa.clear(); clock.t += 60_000; const ok = await post(c.cookie, req); assert.equal(ok.statusCode, 200); assert.equal(ok.data.result.alreadyRolledBack, true);
});
