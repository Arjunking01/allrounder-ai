// Phase 4.2h — C1-A regression: >20 linked missions must never be reported as fully persisted.
// Evidence level: MOCKED (in-memory adapter + fault injection). NOT live Turso.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskStore, MemoryAdapter } from '../api/_lib/task-store.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { handleEngineStorageFailure, MAX_PAUSE_BATCH } from '../api/_lib/engine-guard.js';
import { pauseLedger } from '../api/_lib/quota-pause.js';

const QUOTA = Object.assign(new Error('quota'), { code: 'storage_quota_exhausted', status: 503 });
class Faulty extends MemoryAdapter { failKeys = new Set(); async compareAndSet(k, v, x) { if (this.failKeys.has(k)) throw Object.assign(new Error('down'), { code: 'storage_unavailable', status: 503 }); return super.compareAndSet(k, v, x); } }
async function seed(n, { owner = 'o1', taskId = 't-1', adapter = new Faulty(), start = 0 } = {}) {
  const store = new TaskStore(adapter); const ms = new MissionStore(store); const ids = [];
  for (let i = start; i < start + n; i++) {
    const m = await ms.create(owner, { title: `m${i}`, objective: 'o', steps: ['a'] });
    for (const s of ['planned', 'queued', 'running']) await ms.transition(owner, m.id, s);
    await ms.mutate(owner, m.id, x => { x.linkedTasks.push({ taskId, at: 1, request: 'r' }); x.updatedAt = 1_000_000 + i; return x; });
    ids.push(m.id);
  }
  return { store, ms, adapter, ids };
}
// the C1 fields live under body.pause (quotaBody wraps them); `body` here is that object, `full` the whole response
const unwrap = r => ({ status: r.status, body: r.body.pause, full: r.body });
const run = async (store, owner = 'o1', taskId = 't-1') => unwrap(await handleEngineStorageFailure({ store, owner, e: QUOTA, taskId }));

test('[MOCKED] C1-A boundary: exactly 20 linked missions -> all processed, persisted:true, not truncated', async () => {
  pauseLedger.clear(); const { store } = await seed(MAX_PAUSE_BATCH); const { body } = await run(store);
  assert.equal(body.totalLinked, 20); assert.equal(body.processed, 20); assert.equal(body.omitted, 0); assert.equal(body.truncated, false);
  assert.equal(body.persisted, true); assert.equal(body.missions.length, 20); assert.equal(body.omittedMissionIds, undefined);
});
test('[MOCKED] C1-A boundary: 21 linked missions -> 20 processed, 1 omitted and named, persisted:false, truncation explicit', async () => {
  pauseLedger.clear(); const { store, ms, ids } = await seed(21); const { status, body, full } = await run(store);
  assert.equal(status, 503); assert.equal(body.totalLinked, 21); assert.equal(body.processed, 20); assert.equal(body.omitted, 1); assert.equal(body.truncated, true);
  assert.equal(body.persisted, false, 'omitted mission was not saved: persisted must not be true'); assert.equal(full.persisted === undefined && full.pause.persisted, false); assert.match(full.note, /could NOT be saved/);
  assert.equal(body.omittedMissionIds.length, 1); assert.match(body.truncationNote, /20 of 21/);
  assert.ok(body.missions.every(r => r.persisted === true), 'processed ones really persisted');
  const omittedId = body.omittedMissionIds[0]; assert.equal((await ms.get('o1', omittedId)).state, 'running', 'omitted mission is untouched and not claimed paused');
  const processed = new Set(body.missions.map(r => r.missionId)); assert.equal(processed.size, 20); assert.ok(!processed.has(omittedId)); assert.equal(new Set([...processed, omittedId]).size, 21);
  for (const id of processed) assert.equal((await ms.get('o1', id)).state, 'waiting_for_external_service');
  assert.deepEqual(new Set([...processed, omittedId]), new Set(ids));
});
test('[MOCKED] C1-A: second attempt after truncation processes the remainder (already-waiting ones are idempotent) -> eventually persisted:true', async () => {
  pauseLedger.clear(); const { store, ms } = await seed(21); const first = (await run(store)).body; assert.equal(first.persisted, false);
  // paused ones are no longer ACTIVE, so the retry lookup sees only the remainder
  const second = (await run(store)).body; assert.equal(second.totalLinked, 1); assert.equal(second.truncated, false); assert.equal(second.persisted, true);
  assert.equal((await ms.get('o1', first.omittedMissionIds[0])).state, 'waiting_for_external_service');
});
test('[MOCKED] C1-A partial failure within the batch: persisted:false, failed one reported with persistError, others persisted', async () => {
  pauseLedger.clear(); const { store, adapter, ids, ms } = await seed(5); const bad = ids[2]; adapter.failKeys.add(`mission:${bad}`);
  const { body } = await run(store); assert.equal(body.totalLinked, 5); assert.equal(body.processed, 5); assert.equal(body.truncated, false); assert.equal(body.persisted, false);
  const r = Object.fromEntries(body.missions.map(x => [x.missionId, x])); assert.equal(r[bad].persisted, false); assert.ok(r[bad].persistError);
  assert.equal(body.missions.filter(x => x.persisted).length, 4); assert.equal((await ms.get('o1', bad)).state, 'running', 'failed pause leaves the record unchanged');
});
test('[MOCKED] C1-A truncation AND partial failure together: persisted:false, counts consistent', async () => {
  pauseLedger.clear(); const { store, adapter, ids } = await seed(23); adapter.failKeys.add(`mission:${ids[0]}`); const { body } = await run(store);
  assert.equal(body.totalLinked, 23); assert.equal(body.processed + body.omitted, 23); assert.equal(body.persisted, false); assert.equal(body.truncated, true); assert.equal(body.omitted, 3);
});
test('[MOCKED] C1-A owner isolation: another owner\'s missions linked to the same task id are never listed, counted or paused', async () => {
  pauseLedger.clear(); const adapter = new Faulty(); const a = await seed(2, { owner: 'o1', adapter }); const b = await seed(3, { owner: 'o2', adapter, start: 100 });
  const { body } = await run(a.store, 'o1'); assert.equal(body.totalLinked, 2); assert.equal(body.persisted, true);
  for (const id of b.ids) assert.equal((await b.ms.get('o2', id)).state, 'running');
});
test('[MOCKED] C1-A: explicit missionId path and no-linked path keep their previous semantics', async () => {
  pauseLedger.clear(); const { store, ids } = await seed(2); const one = unwrap(await handleEngineStorageFailure({ store, owner: 'o1', e: QUOTA, missionId: ids[0] })).body;
  assert.equal(one.totalLinked, 1); assert.equal(one.persisted, true); assert.equal(one.truncated, false);
  const none = unwrap(await handleEngineStorageFailure({ store, owner: 'o1', e: QUOTA, taskId: 'no-such-task' })).body; assert.equal(none.persisted, false); assert.equal(none.reason, 'no_active_mission_linked'); assert.equal(none.totalLinked, 0);
});
test('[MOCKED] C1-A: lookup cap — when the owner has >=200 missions the response flags lookupMayBeIncomplete', async () => {
  pauseLedger.clear(); const adapter = new Faulty(); const store = new TaskStore(adapter); const ms = new MissionStore(store);
  for (let i = 0; i < 200; i++) await ms.create('o1', { title: `m${i}`, objective: 'o', steps: ['a'] });
  const { body } = await run(store); assert.equal(body.lookupMayBeIncomplete, true);
});

// ---------------- C1-B: CAS acknowledgement is the persistence contract (no separate read-back) ----------------
class LostResponse extends MemoryAdapter { lose = new Set(); async compareAndSet(k, v, x) { const r = await super.compareAndSet(k, v, x); if (this.lose.has(k)) throw Object.assign(new Error('timeout'), { code: 'storage_timeout', status: 503 }); return r; } }
test('[MOCKED] C1-B lost response: write applied but ack lost -> reported persisted:false (conservative), never persisted:true; a repeat attempt is idempotent and then truthfully persisted:true', async () => {
  pauseLedger.clear(); const a = new LostResponse(); const { store, ms, ids } = await seed(1, { adapter: a }); a.lose.add(`mission:${ids[0]}`);
  const first = (await run(store)).body; assert.equal(first.persisted, false, 'no acknowledgement -> nothing claimed');
  assert.equal((await ms.get('o1', ids[0])).state, 'waiting_for_external_service', 'the write did apply');
  a.lose.clear(); const again = await handleEngineStorageFailure({ store, owner: 'o1', e: QUOTA, missionId: ids[0] }); const m = again.body.pause.missions[0];
  assert.equal(m.persisted, true); assert.equal(m.alreadyWaiting, true);
});
test('[MOCKED] C1-B stale read / concurrent update: a CAS against a stale version is rejected (ok:false) and MissionStore.mutate re-reads and re-applies; no lost update', async () => {
  const a = new MemoryAdapter(); const store = new TaskStore(a); const ms = new MissionStore(store); const { ids } = await seed(1, { adapter: a }); const id = ids[0]; const owner = 'o1';
  const stale = await a.get(`mission:${id}`); await ms.mutate(owner, id, m => { m.title = 'changed by other writer'; return m; });
  assert.equal((await a.compareAndSet(`mission:${id}`, stale.version, { owner, mission: stale.value.mission })).ok, false, 'stale CAS cannot overwrite');
  const paused = await ms.pauseForExternalService(owner, id, { failureClass: 'storage_quota_exhausted' }); assert.equal(paused.state, 'waiting_for_external_service'); assert.equal(paused.title, 'changed by other writer', 'concurrent change preserved');
});
test('[MOCKED] C1-B failed write: CAS rejects -> persisted:false and the stored record is unchanged', async () => {
  pauseLedger.clear(); const { store, adapter, ids, ms } = await seed(1); const before = await ms.get('o1', ids[0]); adapter.failKeys.add(`mission:${ids[0]}`);
  const { body } = await run(store); assert.equal(body.persisted, false); const after = await ms.get('o1', ids[0]); assert.equal(after._version, before._version); assert.equal(after.state, 'running');
});
