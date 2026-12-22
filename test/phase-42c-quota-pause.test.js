// Phase 4.2c — quota-aware mission pausing, truthful status, safe resume. MOCKED: a fault-injecting adapter over MemoryAdapter. NOT live Turso.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { TaskStore, MemoryAdapter, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { NotificationStore } from '../api/_lib/notifications.js';
import { describeStorage } from '../api/_lib/storage-health.js';
import { pauseMissionForQuota, resumeFromQuota, pauseLedger, isQuotaFailure, isTransientFailure } from '../api/_lib/quota-pause.js';
import { missionSummary, missionButtons } from '../src/lib/mission-client.js';
import { setSession } from '../api/_lib/auth.js';
import missionsRoute from '../api/missions.js';

const O = 's1'; const coded = (code, message = code) => Object.assign(new Error(message), { code, status: 503 });
/** MemoryAdapter + switchable faults. fault = { code, ops:Set, key:RegExp|null } while active. */
class FaultAdapter {
  kind = 'turso-libsql'; durable = true; sharedAcrossInstances = true; fault = null; calls = [];
  constructor(base = new MemoryAdapter()) { this.base = base; }
  #maybe(op, key) { this.calls.push(op); const f = this.fault; if (f && f.ops.has(op) && (!f.key || f.key.test(key ?? ''))) throw coded(f.code); }
  block(code, ops = ['get', 'list', 'putIfAbsent', 'compareAndSet', 'deleteIfVersion'], key = null) { this.fault = { code, ops: new Set(ops), key }; } clear() { this.fault = null; }
  async get(k) { this.#maybe('get', k); return this.base.get(k); } async list(p, l, o) { this.#maybe('list', p); return this.base.list(p, l, o); }
  async putIfAbsent(k, v) { this.#maybe('putIfAbsent', k); return this.base.putIfAbsent(k, v); } async compareAndSet(k, e, v) { this.#maybe('compareAndSet', k); return this.base.compareAndSet(k, e, v); }
  async deleteIfVersion(k, e) { this.#maybe('deleteIfVersion', k); return this.base.deleteIfVersion(k, e); }
  async health() { const f = this.fault; return f ? { reachable: false, latencyMs: 1, failureClass: f.code } : { reachable: true, latencyMs: 1, failureClass: null }; }
  get lastHealth() { return { failureClass: this.fault?.code || null }; }
}
const setup = async (state = 'running') => {
  pauseLedger.clear(); const fa = new FaultAdapter(); const ts = new TaskStore(fa); const ms = new MissionStore(ts); const m = await ms.create(O, { title: 'Build report', objective: 'o', steps: ['a', 'b'] });
  for (const s of ['planned', 'queued', ...(state === 'running' ? ['running'] : [])]) await ms.transition(O, m.id, s); await ms.addCheckpoint(O, m.id, 'step a done'); return { fa, ts, ms, id: m.id };
};
const QUOTA = coded('storage_quota_exhausted', 'blocked');

test('[MOCKED] classification helpers: only a confirmed quota class pauses; rate limit/timeout/unavailable are transient; others are neither', () => {
  assert.ok(isQuotaFailure(QUOTA)); assert.ok(!isQuotaFailure(coded('storage_rate_limited'))); for (const c of ['storage_rate_limited', 'storage_timeout', 'storage_unavailable']) assert.ok(isTransientFailure(coded(c)));
  for (const c of ['storage_auth_failed', 'storage_corrupt_record', 'storage_bad_response', 'storage_quota_exhausted']) assert.ok(!isTransientFailure(coded(c)), c);
});
test('[MOCKED] quota when the pause CANNOT be saved (same database is blocked): nothing is claimed; stored state unchanged; status text does not say "paused and preserved"', async () => {
  const { fa, ms, id } = await setup(); fa.block('storage_quota_exhausted'); const calls0 = fa.calls.length;
  const r = await pauseMissionForQuota({ ms, adapter: fa, owner: O, missionId: id, failure: QUOTA }); assert.equal(r.persisted, false); assert.equal(r.notified, false); assert.match(r.note, /could NOT be saved/);
  assert.ok(fa.calls.length - calls0 <= 3, 'exactly one bounded attempt, no retry loop');
  fa.clear(); assert.equal((await ms.get(O, id)).state, 'running', 'record untouched');
  fa.block('storage_quota_exhausted'); const d = await describeStorage(new TaskStore(fa), { env: { TASK_STORE: 'turso', TURSO_DATABASE_URL: 'x', TURSO_AUTH_TOKEN: 'y' }, pauseEvidence: pauseLedger.summary(O) });
  assert.equal(d.status, 'failed'); assert.doesNotMatch(d.label, /paused and preserved/i); assert.match(d.label, /could NOT be saved/); assert.match(d.label, /quota exhausted/);
  const none = await describeStorage(new TaskStore(fa), { env: { TASK_STORE: 'turso', TURSO_DATABASE_URL: 'x', TURSO_AUTH_TOKEN: 'y' }, pauseEvidence: { persisted: 0, unpersisted: 0 } }); assert.match(none.label, /No mission has been recorded as paused/);
});
test('[MOCKED] quota during WRITE (task claim): claim fails, no idempotency record is created, mission is then saved as waiting once the pause write can land; evidence + checkpoint preserved', async () => {
  const { fa, ts, ms, id } = await setup(); const before = await ms.get(O, id); fa.block('storage_quota_exhausted', ['putIfAbsent'], /^idem:/);
  await assert.rejects(ts.claim(O, 'k1', 't1'), isQuotaFailure); assert.equal(await fa.base.get(`idem:${O}:k1`), null);
  const r = await pauseMissionForQuota({ ms, adapter: fa, owner: O, missionId: id, failure: QUOTA, now: 1000 }); assert.equal(r.persisted, true); assert.equal(r.notified, true);
  const m = await ms.get(O, id); assert.equal(m.state, 'waiting_for_external_service'); assert.equal(m.externalWait.failureClass, 'storage_quota_exhausted'); assert.equal(m.externalWait.since, 1000); assert.equal(m.externalWait.automaticRetry, false);
  assert.deepEqual(m.steps, before.steps); assert.deepEqual(m.linkedTasks, before.linkedTasks); assert.ok(m.checkpoints.some(c => c.note === 'step a done'), 'earlier checkpoint kept'); assert.match(m.checkpoints.at(-1).note, /Paused: storage_quota_exhausted/); assert.equal(m.lease, null);
  const n = await new NotificationStore(fa).list(O); assert.equal(n.notifications.length, 1); assert.equal(n.notifications[0].event, 'waiting_external');
  const d = await describeStorage(new TaskStore((fa.block('storage_quota_exhausted'), fa)), { env: { TASK_STORE: 'turso', TURSO_DATABASE_URL: 'x', TURSO_AUTH_TOKEN: 'y' }, pauseEvidence: pauseLedger.summary(O) }); assert.match(d.label, /1 mission\(s\) were saved as waiting/); assert.doesNotMatch(d.label, /could NOT/);
});
test('[MOCKED] quota during READ and during CHECKPOINT persistence: the failed checkpoint is not claimed; previous checkpoint survives; pause is idempotent and notifies once', async () => {
  const { fa, ms, id } = await setup(); const before = await ms.get(O, id);
  fa.block('storage_quota_exhausted', ['get'], /^mission:/); await assert.rejects(ms.get(O, id), isQuotaFailure); fa.clear();
  fa.block('storage_quota_exhausted', ['compareAndSet'], /^mission:/); await assert.rejects(ms.addCheckpoint(O, id, 'step b done'), isQuotaFailure); fa.clear();
  const m1 = await ms.get(O, id); assert.equal(m1.checkpoints.length, before.checkpoints.length); assert.ok(!m1.checkpoints.some(c => c.note === 'step b done'));
  const a = await pauseMissionForQuota({ ms, adapter: fa, owner: O, missionId: id, failure: QUOTA }); const b = await pauseMissionForQuota({ ms, adapter: fa, owner: O, missionId: id, failure: QUOTA });
  assert.equal(a.persisted, true); assert.equal(b.persisted, true); assert.equal(b.alreadyWaiting, true); assert.equal(b.notified, false); assert.equal((await new NotificationStore(fa).list(O)).notifications.length, 1);
  assert.equal((await ms.get(O, id)).checkpoints.filter(c => /Paused/.test(c.note)).length, 1, 'no duplicate pause checkpoint');
});
test('[MOCKED] non-executing missions are not "paused" (nothing to pause) and say so', async () => {
  const { fa, ms, id } = await setup('queued'); await ms.transition(O, id, 'paused'); const r = await pauseMissionForQuota({ ms, adapter: fa, owner: O, missionId: id, failure: QUOTA }); assert.equal(r.persisted, false); assert.match(r.note, /not executing|nothing to pause/); assert.equal((await ms.get(O, id)).state, 'paused');
});

// ---- HTTP handler: rate limit / timeout must NOT pause; quota must; no automatic retry
const login = () => { const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r); return r.headers['Set-Cookie'].split(';')[0]; };
async function call(method, body, query, cookie) { const res = { statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader() {} }; await missionsRoute(Object.assign(new EventEmitter(), { method, body, query, headers: { cookie } }), res); return res; }
test('[MOCKED] API: temporary rate limit and timeout leave the mission running (no pause); confirmed quota pauses it, once, with retry:false', async () => {
  process.env.SESSION_SECRET = 'quota-secret'; pauseLedger.clear(); const fa = new FaultAdapter(); setTaskStoreForTests(new TaskStore(fa)); const ck = login(); const sid = (await (async () => { const r = await call('POST', { action: 'create', mission: { title: 'M', steps: ['x'] } }, {}, ck); return r.data.mission; })());
  const owner = sid.owner; const ms = new MissionStore(new TaskStore(fa)); for (const s of ['planned', 'queued', 'running']) await ms.transition(owner, sid.id, s);
  for (const code of ['storage_rate_limited', 'storage_timeout']) { fa.block(code, ['compareAndSet'], /^mission:/); const r = await call('POST', { action: 'checkpoint', id: sid.id, note: 'n' }, {}, ck); fa.clear(); assert.equal(r.statusCode, 503, code); assert.equal(r.data.pause, undefined, `${code} must not pause`); assert.equal((await ms.get(owner, sid.id)).state, 'running'); }
  fa.block('storage_quota_exhausted', ['compareAndSet'], /^mission:/); const q = await call('POST', { action: 'checkpoint', id: sid.id, note: 'n' }, {}, ck); assert.equal(q.statusCode, 503); assert.equal(q.data.code, 'storage_quota_exhausted'); assert.equal(q.data.retry, false); assert.equal(q.data.pause.persisted, false, 'writes are still blocked, so no pause is claimed');
  fa.clear(); const q2 = await call('POST', { action: 'checkpoint', id: sid.id, note: 'n' }, {}, ck); assert.equal(q2.statusCode, 200);
  fa.block('storage_quota_exhausted', ['compareAndSet'], /^mission:.*never-matches/); assert.equal((await ms.get(owner, sid.id)).state, 'running'); fa.clear();
  const p = await pauseMissionForQuota({ ms, adapter: fa, owner, missionId: sid.id, failure: QUOTA }); assert.equal(p.persisted, true);
  const g = await call('GET', undefined, { id: sid.id }, ck); assert.equal(g.data.mission.state, 'waiting_for_external_service'); assert.equal(g.data.mission.externalWait.failureClass, 'storage_quota_exhausted');
  const bad = await call('POST', { action: 'transition', id: sid.id, to: 'queued' }, {}, ck); assert.equal(bad.statusCode, 409); assert.equal(bad.data.code, 'use_resume');
  fa.block('storage_quota_exhausted'); const stillDown = await call('POST', { action: 'resume_external', id: sid.id }, {}, ck); fa.clear(); assert.notEqual(stillDown.statusCode, 200);
  const ok = await call('POST', { action: 'resume_external', id: sid.id }, {}, ck); assert.equal(ok.statusCode, 200); assert.equal(ok.data.mission.state, 'queued'); const dup = await call('POST', { action: 'resume_external', id: sid.id }, {}, ck); assert.equal(dup.statusCode, 200); assert.equal(dup.data.alreadyResumed, true);
});

// ---- restart / resume / cancel / duplicates
test('[MOCKED] restart while waiting: a new server instance still sees the saved wait, recover() never re-queues it, resume is refused while the service is still down', async () => {
  const { fa, ms, id } = await setup(); await pauseMissionForQuota({ ms, adapter: fa, owner: O, missionId: id, failure: QUOTA }); pauseLedger.clear();
  const ms2 = new MissionStore(new TaskStore(fa)); assert.equal((await ms2.get(O, id)).state, 'waiting_for_external_service'); assert.deepEqual(await ms2.recover(O, { now: Date.now() + 3_600_000 }), [], 'recovery does not touch a waiting mission');
  fa.block('storage_quota_exhausted', ['putIfAbsent']); await assert.rejects(resumeFromQuota({ ms: ms2, adapter: fa, owner: O, missionId: id }), x => x.code === 'service_still_unavailable' && x.status === 409);
  fa.clear(); assert.equal((await ms2.get(O, id)).state, 'waiting_for_external_service');
});
test('[MOCKED] recovery after quota returns: re-queued; history shows one resume; wait record is closed, not erased', async () => {
  const { fa, ms, id } = await setup(); await pauseMissionForQuota({ ms, adapter: fa, owner: O, missionId: id, failure: QUOTA });
  const r = await resumeFromQuota({ ms, adapter: fa, owner: O, missionId: id }); assert.equal(r.resumed, true); assert.equal(r.mission.state, 'queued'); assert.equal(r.mission.externalWait.resolvedTo, 'queued'); assert.equal(r.mission.history.filter(h => h.from === 'waiting_for_external_service').length, 1);
});
test('[MOCKED] resume reconciles first: a linked CORE task that may have run is NOT re-queued (mission needs attention instead)', async () => {
  const { fa, ms, id } = await setup(); await fa.base.putIfAbsent('task:t1', { owner: O, task: { id: 't1', state: 'running', request: 'send the email', owner: O } }); await ms.linkTask(O, id, 't1');
  await pauseMissionForQuota({ ms, adapter: fa, owner: O, missionId: id, failure: QUOTA }); const r = await resumeFromQuota({ ms, adapter: fa, owner: O, missionId: id });
  assert.equal(r.resumed, false); assert.equal(r.mission.state, 'needs_attention'); assert.match(r.mission.error, /NOT re-run/); assert.equal((await fa.base.get('task:t1')).value.task.state, 'running', 'task untouched');
});
test('[MOCKED] cancellation while waiting works and a later resume is a harmless no-op; duplicate/concurrent resumes transition once', async () => {
  const a = await setup(); await pauseMissionForQuota({ ms: a.ms, adapter: a.fa, owner: O, missionId: a.id, failure: QUOTA }); await a.ms.transition(O, a.id, 'cancelled'); const r = await resumeFromQuota({ ms: a.ms, adapter: a.fa, owner: O, missionId: a.id }); assert.equal(r.alreadyResumed, true); assert.equal(r.mission.state, 'cancelled');
  const b = await setup(); await pauseMissionForQuota({ ms: b.ms, adapter: b.fa, owner: O, missionId: b.id, failure: QUOTA }); const both = await Promise.all([1, 2, 3].map(() => resumeFromQuota({ ms: b.ms, adapter: b.fa, owner: O, missionId: b.id })));
  assert.ok(both.every(x => x.mission.state === 'queued')); assert.equal((await b.ms.get(O, b.id)).history.filter(h => h.from === 'waiting_for_external_service').length, 1);
});
test('[MOCKED] UI view-model: waiting note states what was saved, the cause and that nothing retries; Resume uses the checked resume action', async () => {
  const { fa, ms, id } = await setup(); await pauseMissionForQuota({ ms, adapter: fa, owner: O, missionId: id, failure: QUOTA }); const m = await ms.get(O, id); const s = missionSummary(m);
  assert.match(s.waitingNote, /quota exhausted/); assert.match(s.waitingNote, /No automatic retry/); assert.equal(s.waiting, true); const resume = missionButtons(m).find(b => b.to === 'queued'); assert.equal(resume.label, 'Resume'); assert.equal(resume.action, 'resume_external');
  assert.equal(missionButtons({ ...m, state: 'paused' }).find(b => b.to === 'queued').action, 'transition');
});
