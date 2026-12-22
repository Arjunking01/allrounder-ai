// Phase 4.2o — validators must accept what the REAL writers produce (the 4.2n browser-QA failures came from hand-made fixtures of the wrong shape).
// ENVIRONMENT: MemoryAdapter + the real NotificationStore / MissionStore / TaskStore idempotency / RunStore+Orchestrator writers. MOCKED storage, no live service.
import test from 'node:test'; import assert from 'node:assert/strict';
import { MemoryAdapter, TaskStore } from '../api/_lib/task-store.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { NotificationStore, EVENTS } from '../api/_lib/notifications.js';
import { RunStore, Orchestrator } from '../api/_lib/orchestrator.js';
import { exportMetadata, importMetadata } from '../api/_lib/store-backup.js';
const O = 'r'.repeat(24);
const roundTrip = async src => { const bundle = await exportMetadata(src, O); const dst = new MemoryAdapter(); const res = await importMetadata(dst, O, bundle); return { bundle, dst, res }; };

test('[MOCKED] EVERY real notification event (as written by NotificationStore.emit) exports and restores byte-for-byte; nothing is rejected or excluded', async () => {
  const a = new MemoryAdapter(); let t = 1_765_000_000_000; const n = new NotificationStore(a, { now: () => ++t });
  for (const ev of Object.keys(EVENTS)) { const r = await n.emit(O, { event: ev, missionId: 'm-1', ref: `ref-${ev}`, title: `Title for ${ev}`, detail: 'detail text' }); assert.equal(r.duplicate, false, ev); }
  const { bundle, dst, res } = await roundTrip(a); assert.equal(res.status, 'imported', JSON.stringify(res.problems)); assert.deepEqual(res.excluded, []);
  const notifs = bundle.records.filter(r => r.key.startsWith('notif:')); assert.equal(notifs.length, Object.keys(EVENTS).length);
  for (const r of notifs) assert.deepEqual((await dst.get(r.key)).value, r.value, r.key);
});
test('[MOCKED] real missions (MissionStore.create) restore; a real mission holding an unexpired run lease is excluded and reported', async () => {
  const a = new MemoryAdapter(); const ms = new MissionStore(new TaskStore(a)); const m = await ms.create(O, { title: 'Real mission', objective: 'Do a real thing carefully' }); const id = m.id || m.mission?.id; assert.ok(id);
  let { res } = await roundTrip(a); assert.equal(res.status, 'imported', JSON.stringify(res.problems)); assert.deepEqual(res.excluded, []);
  const cur = await a.get(`mission:${id}`); await a.compareAndSet(`mission:${id}`, cur.version, { ...cur.value, mission: { ...cur.value.mission, state: 'running', lease: { holder: 'executor', until: Date.now() + 600_000 } } });
  ({ res } = await roundTrip(a)); assert.deepEqual(res.excluded, [{ key: `mission:${id}`, reason: 'mission_active_lease_not_restored' }]);
});
test('[MOCKED] every REAL idempotency state (TaskStore.claim/finish, incl. taskId null) restores; a LIVE running claim is excluded', async () => {
  const a = new MemoryAdapter(); const ts = new TaskStore(a); const past = Date.now() - 3_600_000;
  for (const [k, st, taskId] of [['k-done', 'done', 'task-1'], ['k-awaiting', 'awaiting', 'task-2'], ['k-cancelled', 'cancelled', 'task-3'], ['k-failed', 'failed', undefined], ['k-expired-running', null, null]]) {
    await ts.claim(O, k, null, { now: past, leaseMs: 1000 }); if (st) await ts.finish(O, k, st, { now: past + 10, taskId });
  }
  let { res } = await roundTrip(a); assert.equal(res.status, 'imported', JSON.stringify(res.problems)); assert.deepEqual(res.excluded, [], 'expired running claim + finished claims are inert history');
  await ts.claim(O, 'k-live', null); ({ res } = await roundTrip(a)); assert.deepEqual(res.excluded, [{ key: `idem:${O}:k-live`, reason: 'idem_running_claim_not_restored' }]);
});
test('[MOCKED] real orchestrator runs (Orchestrator.create): an unfinished run is excluded; the same real record in a terminal state restores', async () => {
  const a = new MemoryAdapter(); const o = new Orchestrator({ store: new RunStore(a), invoke: async () => { throw new Error('unused'); }, files: async () => [], readFile: async () => Buffer.alloc(0), skills: async () => ({}) });
  const run = await o.create(O, 'm-1', { objective: 'Implement the real feature safely', scope: ['src/a.js'], title: 'Real run' }); assert.equal(run.state, 'created');
  let { res } = await roundTrip(a); assert.equal(res.status, 'imported', JSON.stringify(res.problems)); assert.deepEqual(res.excluded.map(x => x.reason), ['orun_unfinished_run_not_restored']);
  const key = `orun:${O}:m-1:${run.id}`; const cur = await a.get(key); await a.compareAndSet(key, cur.version, { ...cur.value, state: 'failed' }); ({ res } = await roundTrip(a)); assert.equal(res.status, 'imported'); assert.deepEqual(res.excluded, []);
});
