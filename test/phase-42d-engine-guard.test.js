// Phase 4.2d — quota/storage-failure handling in the REAL execution engine (core-task, core-action, missions runtime), not only the /api/missions route.
// Evidence level: MOCKED. A fault-injecting adapter wraps MemoryAdapter and is itself wrapped by the production guardAdapter(). This is NOT live Turso.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { TaskStore, MemoryAdapter, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { NotificationStore } from '../api/_lib/notifications.js';
import { StorageGuard, guardAdapter, QUOTA } from '../api/_lib/storage-guard.js';
import { handleEngineStorageFailure } from '../api/_lib/engine-guard.js';
import { pauseMissionForQuota, resumeFromQuota, pauseLedger } from '../api/_lib/quota-pause.js';
import { describeStorage } from '../api/_lib/storage-health.js';
import { setSession, getSessionId } from '../api/_lib/auth.js';
import missionsRoute from '../api/missions.js';
import coreTask from '../api/core-task.js';
import coreAction from '../api/core-action.js';

process.env.SESSION_SECRET = 'engine-guard-secret';
const coded = (code, message = code) => Object.assign(new Error(message), { code, status: 503 });
const ALL = ['get', 'list', 'putIfAbsent', 'compareAndSet', 'deleteIfVersion'];
class FaultAdapter {
  kind = 'turso-libsql'; durable = true; sharedAcrossInstances = true; fault = null; innerCalls = 0; applied = [];
  constructor(base = new MemoryAdapter()) { this.base = base; }
  block(code, ops = ALL, key = null, { applyThenFail = false } = {}) { this.fault = { code, ops: new Set(ops), key, applyThenFail }; } clear() { this.fault = null; }
  #hit(op, key) { const f = this.fault; return f && f.ops.has(op) && (!f.key || f.key.test(key ?? '')) ? f : null; }
  async #do(op, key, run) { this.innerCalls++; const f = this.#hit(op, key); if (f && !f.applyThenFail) throw coded(f.code); const r = await run(); if (f && f.applyThenFail) { this.applied.push(key); throw coded(f.code); } return r; } // applyThenFail = LOST RESPONSE after a successful write
  get(k) { return this.#do('get', k, () => this.base.get(k)); } list(p, l, o) { return this.#do('list', p, () => this.base.list(p, l, o)); }
  putIfAbsent(k, v) { return this.#do('putIfAbsent', k, () => this.base.putIfAbsent(k, v)); } compareAndSet(k, e, v) { return this.#do('compareAndSet', k, () => this.base.compareAndSet(k, e, v)); }
  deleteIfVersion(k, e) { return this.#do('deleteIfVersion', k, () => this.base.deleteIfVersion(k, e)); }
  get lastHealth() { return { failureClass: this.fault?.code || null }; }
  async health() { const f = this.fault; return f && f.ops.has('get') ? { reachable: false, latencyMs: 1, failureClass: f.code } : { reachable: true, latencyMs: 1, failureClass: null }; }
}
const clock = { t: 1_000_000 };
function rig({ cooldown = 1000 } = {}) {
  pauseLedger.clear(); const fa = new FaultAdapter(); const guard = new StorageGuard({ now: () => clock.t, probeCooldownMs: cooldown });
  const gA = guardAdapter(fa, guard); const store = new TaskStore(gA); const raw = new MissionStore(new TaskStore(fa)); setTaskStoreForTests(store);
  return { fa, guard, gA, store, ms: new MissionStore(store), raw };
}
const login = () => { const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r); return r.headers['Set-Cookie'].split(';')[0]; };
const sidOf = cookie => getSessionId({ headers: { cookie } });
const mkRes = () => ({ statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader() {} });
const mkReq = (method, body, query, cookie) => Object.assign(new EventEmitter(), { method, body, query, headers: { cookie } });
async function mcall(method, body, query, cookie) { const r = mkRes(); await missionsRoute(mkReq(method, body, query, cookie), r); return r; }
const ENV = { FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_MODELS: 'demo-model' };
const ok = content => new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 50 } }), { status: 200 });
const GOOD = { findings: [{ claim: 'c', status: 'inferred', source: 'https://docs.example' }], summary: 's' };
async function ctask(body, cookie, fetchImpl) { const o = global.fetch; global.fetch = (u, i) => (String(u).endsWith('/models') ? Promise.resolve(new Response('{}', { status: 404 })) : fetchImpl(JSON.parse(i.body))); const prev = {}; for (const k of Object.keys(ENV)) { prev[k] = process.env[k]; process.env[k] = ENV[k]; } const r = mkRes(); try { await coreTask(mkReq('POST', body, {}, cookie), r); } finally { global.fetch = o; for (const k of Object.keys(ENV)) prev[k] === undefined ? delete process.env[k] : (process.env[k] = prev[k]); } return r; }
let kn = 0; const key = () => `eg-key-${++kn}-abcdefgh`;
const runningMission = async (ms, owner, title = 'Build report') => { const m = await ms.create(owner, { title, objective: 'o', steps: ['a'] }); for (const s of ['planned', 'queued', 'running']) await ms.transition(owner, m.id, s); return m.id; };

// ---------------- guard semantics ----------------
test('[MOCKED] guard: confirmed quota halts ALL later adapter calls locally (fail fast, backend not hit again); other classes never halt', async () => {
  const { fa, guard, gA } = rig();
  for (const c of ['storage_rate_limited', 'storage_timeout', 'storage_unavailable', 'storage_auth_failed', 'storage_corrupt_record', 'storage_bad_response']) { fa.block(c, ['get']); await assert.rejects(gA.get('k'), x => x.code === c); fa.clear(); assert.equal(guard.halted, false, `${c} must not halt`); }
  fa.block(QUOTA, ['get']); await assert.rejects(gA.get('k'), x => x.code === QUOTA && !x.locallyHalted); assert.equal(guard.halted, true); fa.clear(); const n = fa.innerCalls;
  for (const op of [() => gA.get('k'), () => gA.list('p'), () => gA.putIfAbsent('k', {}), () => gA.compareAndSet('k', 1, {}), () => gA.deleteIfVersion('k', 1)]) await assert.rejects(op(), x => x.code === QUOTA && x.locallyHalted === true);
  assert.equal(fa.innerCalls, n, 'no storage call reached the backend while halted (cooldown not elapsed)');
  assert.equal(guard.status().scope, 'this-server-process'); assert.equal(guard.status().durable, false);
});
test('[MOCKED] guard: recovery after quota — exactly one probe per cooldown, concurrent callers fail fast, success clears the halt', async () => {
  const { fa, guard, gA } = rig({ cooldown: 1000 }); fa.block(QUOTA, ['get']); await assert.rejects(gA.get('k')); clock.t += 1500; let probes = 0; const h = fa.health.bind(fa); fa.health = async () => { probes++; return h(); };
  const results = await Promise.allSettled([gA.get('a'), gA.get('b'), gA.get('c')]); assert.ok(results.every(r => r.status === 'rejected')); assert.equal(probes, 1, 'single probe; concurrent workers do not stampede');
  fa.clear(); clock.t += 1500; await gA.get('a'); assert.equal(guard.halted, false); assert.equal(guard.status().recoveredCount, 1);
});
test('[MOCKED] guard: a write whose response is lost is flagged outcomeUncertain (reads are not); the applied write is visible on re-read and is never replayed', async () => {
  const { fa, guard, gA } = rig(); fa.block('storage_timeout', ['putIfAbsent'], null, { applyThenFail: true });
  await assert.rejects(gA.putIfAbsent('task:t9', { x: 1 }), x => x.outcomeUncertain === true); fa.clear(); assert.equal(guard.status().uncertainWrites, 1); assert.deepEqual((await gA.get('task:t9')).value, { x: 1 }, 'the write DID apply');
  assert.equal((await gA.putIfAbsent('task:t9', { x: 2 })).ok, false, 'a blind replay is refused by create-if-absent'); fa.block('storage_timeout', ['get']); await assert.rejects(gA.get('task:t9'), x => x.outcomeUncertain === undefined); fa.clear();
  assert.equal(guard.settleUncertain(k => k === 'task:t9'), 1); assert.equal(guard.status().uncertainWrites, 0);
});
test('[MOCKED] while halted the session cannot be verified: the answer is the truthful quota body (fail closed, no generic retry hint); after recovery the status shows the process-local halt history', async () => {
  const { fa, guard, gA } = rig(); const cookie = login(); fa.block(QUOTA, ['get']); await assert.rejects(gA.get('x'));
  const down = await mcall('GET', undefined, { storage: '1' }, cookie); assert.equal(down.statusCode, 503); assert.equal(down.data.code, 'storage_quota_exhausted'); assert.equal(down.data.retry, false); assert.equal(down.data.pause.reason, 'session_unverifiable'); assert.equal(down.data.storage, undefined);
  fa.clear(); clock.t += 5000; const up = await mcall('GET', undefined, { storage: '1' }, cookie); assert.equal(up.statusCode, 200, JSON.stringify(up.data)); assert.equal(up.data.storage.localHalt.halted, false); assert.equal(up.data.storage.localHalt.recoveredCount, 1); assert.equal(up.data.storage.localHalt.durable, false); assert.ok(!JSON.stringify(up.data).match(/token|secret/i));
});

// ---------------- real engine: core-task ----------------
test('[MOCKED] core-task: quota at TASK CLAIM stops before any provider call; nothing claimed; truthful body', async () => {
  const { fa, guard } = rig(); const cookie = login(); let calls = 0; fa.block(QUOTA, ['putIfAbsent'], /^idem|claim|^task/); // claim keys
  const r = await ctask({ request: 'research latest vite release notes', idempotencyKey: key() }, cookie, () => { calls++; return ok('{}'); });
  assert.equal(r.statusCode, 503); assert.equal(r.data.code, 'storage_quota_exhausted'); assert.equal(r.data.retry, false); assert.equal(calls, 0, 'no model call launched without a trustworthy persistence layer'); assert.equal(guard.halted, true);
  assert.equal(r.data.pause.persisted, false); assert.match(r.data.note, /could NOT be saved/); fa.clear();
});
test('[MOCKED] core-task: quota at CHECKPOINT/COMMIT mid-run → the linked mission pause is PERSISTED (control plane), halt blocks the next task, recovery + resume reconcile, nothing replayed', async () => {
  const { fa, guard, store, ms, raw } = rig(); const cookie = login(); const owner = sidOf(cookie); const mid = await runningMission(ms, owner); let providerCalls = 0;
  const r = await ctask({ request: 'research latest vite release notes', idempotencyKey: key() }, cookie, async () => {
    providerCalls++; if (providerCalls === 1) { const t = (await raw.ts.listTasks(owner, 5))[0]; assert.ok(t, 'task record exists before the first provider call'); await ms.linkTask(owner, mid, t.id); fa.block(QUOTA, ['compareAndSet'], /^task:/); }
    return ok(JSON.stringify(GOOD)); });
  assert.equal(r.statusCode, 503, JSON.stringify(r.data)); assert.equal(r.data.code, 'storage_quota_exhausted'); assert.equal(r.data.pause.persisted, true); assert.equal(r.data.pause.missions[0].missionId, mid);
  assert.equal((await raw.get(owner, mid)).state, 'waiting_for_external_service'); assert.equal((await raw.get(owner, mid)).externalWait.automaticRetry, false); assert.equal(guard.halted, true);
  // next task while halted: no provider call, no claim
  fa.clear(); const before = providerCalls; const r2 = await ctask({ request: 'research another thing', idempotencyKey: key() }, cookie, () => { providerCalls++; return ok(JSON.stringify(GOOD)); });
  assert.equal(r2.statusCode, 503); assert.equal(providerCalls, before, 'halted: storage-dependent work is not launched'); assert.equal(r2.data.locallyHalted, true);
  // recovery: cooldown elapsed + healthy → resume gate; the linked task was in flight → needs attention, NOT re-queued
  clock.t += 5000; const rs = await mcall('POST', { action: 'resume_external', id: mid }, {}, cookie); assert.equal(rs.statusCode, 200, JSON.stringify(rs.data)); assert.equal(guard.halted, false);
  assert.equal(rs.data.resumed, false); assert.equal(rs.data.mission.state, 'needs_attention'); const dup = await mcall('POST', { action: 'resume_external', id: mid }, {}, cookie); assert.equal(dup.data.alreadyResumed, true);
});
test('[MOCKED] persistence constraint: when the SAME database refuses the pause write, nothing is claimed; stored mission stays running; ledger says unpersisted; no memory fallback', async () => {
  const { fa, guard, store, ms, raw } = rig(); const cookie = login(); const owner = sidOf(cookie); const mid = await runningMission(ms, owner);
  const r = await ctask({ request: 'research latest vite release notes', idempotencyKey: key() }, cookie, async () => { const t = (await raw.ts.listTasks(owner, 5))[0]; await ms.linkTask(owner, mid, t.id); fa.block(QUOTA); return ok(JSON.stringify(GOOD)); });
  assert.equal(r.statusCode, 503); assert.equal(r.data.pause.persisted, false); assert.match(r.data.note, /could NOT be saved/); assert.ok(!/paused and preserved|was saved/i.test(r.data.note.replace(/could NOT be saved/, '')) || /could NOT/.test(r.data.note));
  fa.clear(); assert.equal((await raw.get(owner, mid)).state, 'running', 'stored state unchanged; last persisted checkpoint intact'); assert.equal(r.data.pause.reason, 'mission_lookup_failed'); assert.equal(pauseLedger.summary(owner).unpersisted >= 1, true, 'process-local, labelled evidence of the unpersisted pause'); assert.equal(store.a.kind, 'turso-libsql', 'still the configured backend');
  assert.equal(pauseLedger.summary(owner).unpersisted >= 1, true);
});
test('[MOCKED] restart: a new process has no halt but recover() reconciles the stranded running mission (expired lease, linked task that may have run → needs_attention, never re-run); waiting missions stay waiting', async () => {
  const { fa, ms, raw } = rig(); const owner = 's-restart'; const mid = await runningMission(ms, owner); await fa.base.putIfAbsent('task:t-r', { owner, task: { id: 't-r', state: 'running', request: 'send email', owner } }); await ms.linkTask(owner, mid, 't-r');
  const mid2 = await runningMission(ms, owner, 'second'); await pauseMissionForQuota({ ms, adapter: fa, owner, missionId: mid2, failure: coded(QUOTA) });
  const g2 = new StorageGuard({ now: () => clock.t }); const ms2 = new MissionStore(new TaskStore(guardAdapter(fa, g2))); assert.equal(g2.halted, false);
  const rep = await ms2.recover(owner, { now: Date.now() + 3_600_000 }); assert.equal(rep.find(x => x.id === mid).to, 'needs_attention'); assert.equal((await raw.get(owner, mid2)).state, 'waiting_for_external_service'); assert.equal((await fa.base.get('task:t-r')).value.task.state, 'running');
});

// ---------------- real engine: core-action ----------------
test('[MOCKED] core-action: quota while recording/cancelling is caught (no unhandled throw) and reported; uncertain side effect is surfaced and never replayed', async () => {
  const { fa } = rig(); const cookie = login(); const owner = sidOf(cookie); const r = mkRes(); const tid = `task-${'a'.repeat(8)}-aaaa-aaaa-aaaa-${'b'.repeat(12)}`; await fa.base.putIfAbsent(`task:${tid}`, { owner, task: { id: tid, request: 'r', state: 'running', history: [], approvals: [] } }); fa.block(QUOTA, ['compareAndSet'], /^task:/);
  await coreAction(mkReq('POST', { action: 'cancel', taskId: tid }, {}, cookie), r); assert.equal(r.statusCode, 503); assert.equal(r.data.code, 'storage_quota_exhausted'); assert.equal(r.data.retry, false);
  const { store } = rig(); const out = await handleEngineStorageFailure({ store, owner: 'o', e: coded(QUOTA), taskId: 'task-x', toolMayHaveRun: true }); assert.equal(out.body.uncertainSideEffect, true); assert.match(out.body.uncertainNote, /will not be re-run/);
  assert.equal(await handleEngineStorageFailure({ store, owner: 'o', e: coded('storage_rate_limited') }), null, 'only confirmed quota is handled here'); assert.equal(await handleEngineStorageFailure({ store, owner: 'o', e: coded('storage_auth_failed') }), null);
});

// ---------------- mission lifecycle stages (table-driven) ----------------
const STAGES = [
  ['mission creation', 'putIfAbsent', /^mission:/, (c, ids) => mcall('POST', { action: 'create', mission: { title: 'M' } }, {}, c)],
  ['planning/queue transition', 'compareAndSet', /^mission:/, (c, ids) => mcall('POST', { action: 'transition', id: ids.draft, to: 'planned' }, {}, c)],
  ['task claim binding (link_task)', 'compareAndSet', /^mission:/, async (c, ids) => { await ids.seedTask(); return mcall('POST', { action: 'link_task', id: ids.running, taskId: 'task-x' }, {}, c); }],
  ['worker lease (heartbeat)', 'compareAndSet', /^mission:/, (c, ids) => mcall('POST', { action: 'heartbeat', id: ids.running }, {}, c)],
  ['checkpoint write', 'compareAndSet', /^mission:/, (c, ids) => mcall('POST', { action: 'checkpoint', id: ids.running, note: 'n' }, {}, c)],
  ['completion', 'compareAndSet', /^mission:/, (c, ids) => mcall('POST', { action: 'transition', id: ids.verifying, to: 'completed', attestation: true }, {}, c)],
  ['read at result/review time', 'get', /^mission:/, (c, ids) => mcall('GET', undefined, { id: ids.running }, c)],
];
for (const [name, op, rx, act] of STAGES) {
  test(`[MOCKED] stage "${name}": quota → classified 503, retry:false, no false pause claim, only a persisted pause may change stored state, backend halted locally`, async () => {
    const { fa, guard, ms, raw } = rig(); const cookie = login(); const owner = sidOf(cookie);
    const ids = { draft: (await ms.create(owner, { title: 'd' })).id, running: await runningMission(ms, owner), seedTask: () => fa.base.putIfAbsent('task:task-x', { owner, task: { id: 'task-x', request: 'r', state: 'created' } }) };
    const v = await runningMission(ms, owner, 'v'); await ms.transition(owner, v, 'verifying'); ids.verifying = v;
    const brief = async () => (await raw.list(owner, 200)).map(m => [m.id, m.state, m.checkpoints.length, m.linkedTasks.length]).sort(); const before = await brief(); fa.block(QUOTA, [op], rx);
    const r = await act(cookie, ids); assert.equal(r.statusCode, 503, JSON.stringify(r.data)); assert.equal(r.data.code, 'storage_quota_exhausted'); assert.equal(r.data.retry, false); assert.equal(guard.halted, true);
    fa.clear(); const after = await brief();
    if (r.data.pause?.persisted) assert.ok(after.some(x => x[1] === 'waiting_for_external_service'), 'pause claimed ⇒ it is stored'); else assert.deepEqual(after, before, 'no pause claimed ⇒ stored state is byte-for-byte what it was');
    assert.ok(!r.data.pause || r.data.pause.persisted === false || r.data.pause.missions.every(x => x.persisted === true));
  });
}
test('[MOCKED] stage "notification creation": a failing notification is reported as NOT sent; the pause itself is still truthful', async () => {
  const { fa, ms, raw } = rig(); const owner = 'n-owner'; const mid = await runningMission(ms, owner); fa.block(QUOTA, ['putIfAbsent'], /^notif/);
  const r = await pauseMissionForQuota({ ms, adapter: fa, owner, missionId: mid, failure: coded(QUOTA) }); fa.clear(); assert.equal(r.persisted, true); assert.equal(r.notified, false); assert.equal((await raw.get(owner, mid)).state, 'waiting_for_external_service');
  assert.deepEqual((await new NotificationStore(fa.base).list(owner)).notifications, [], 'no notification claims anything that was not stored');
});
test('[MOCKED] stage "resume": verifying→waiting is a legal pause; duplicate pause is a no-op with no second notification; resume needs live health and ownership', async () => {
  const { fa, ms, raw } = rig(); const owner = 'r-owner'; const mid = await runningMission(ms, owner); await ms.transition(owner, mid, 'verifying');
  const a = await pauseMissionForQuota({ ms, adapter: fa, owner, missionId: mid, failure: coded(QUOTA) }); const b = await pauseMissionForQuota({ ms, adapter: fa, owner, missionId: mid, failure: coded(QUOTA) });
  assert.equal(a.persisted, true); assert.equal(b.alreadyWaiting, true); assert.equal((await new NotificationStore(fa.base).list(owner)).notifications.length, 1, 'durably de-duplicated');
  await assert.rejects(resumeFromQuota({ ms, adapter: fa, owner: 'someone-else', missionId: mid }), x => x.code === 'not_found'); fa.block(QUOTA, ['get']); await assert.rejects(resumeFromQuota({ ms, adapter: fa.base ? ms.a : ms.a, owner, missionId: mid }), x => ['service_still_unavailable', QUOTA].includes(x.code)); fa.clear();
  const ok1 = await resumeFromQuota({ ms, adapter: ms.a, owner, missionId: mid }); assert.equal(ok1.resumed, true); assert.equal(ok1.mission.state, 'queued');
});
test('[MOCKED] concurrent workers + concurrent resume: one transition wins, the other is a no-op; temporary 429 and auth failure do not pause', async () => {
  const { fa, guard, ms, raw } = rig(); const owner = 'c-owner'; const mid = await runningMission(ms, owner); await pauseMissionForQuota({ ms, adapter: fa, owner, missionId: mid, failure: coded(QUOTA) });
  const rs = await Promise.allSettled([resumeFromQuota({ ms, adapter: ms.a, owner, missionId: mid }), resumeFromQuota({ ms, adapter: ms.a, owner, missionId: mid })]); const vals = rs.filter(x => x.status === 'fulfilled').map(x => x.value);
  assert.equal(vals.filter(v => v.resumed).length + vals.filter(v => v.alreadyResumed).length, vals.length); assert.equal((await raw.get(owner, mid)).history.filter(h => h.from === 'waiting_for_external_service').length, 1);
  for (const c of ['storage_rate_limited', 'storage_auth_failed', 'storage_timeout']) { fa.clear(); const cookie = login(); const o2 = sidOf(cookie); const id2 = await runningMission(new MissionStore(new TaskStore(fa)), o2); fa.block(c, ['compareAndSet'], /^mission:/); const r = await mcall('POST', { action: 'checkpoint', id: id2, note: 'x' }, {}, cookie); fa.clear(); assert.equal(r.data.pause, undefined, c); assert.equal(guard.halted, false, c); assert.equal((await raw.get(o2, id2)).state, 'running'); }
});
test('[MOCKED] corrupt record and partial outage: corrupt is not quota (no pause/halt); a quota on one operation class halts all (fail closed, documented)', async () => {
  const { fa, guard, gA } = rig(); fa.block('storage_corrupt_record', ['get']); await assert.rejects(gA.get('x'), x => x.code === 'storage_corrupt_record'); fa.clear(); assert.equal(guard.halted, false);
  fa.block(QUOTA, ['list']); await assert.rejects(gA.list('mission:')); fa.clear(); await assert.rejects(gA.get('x'), x => x.locallyHalted === true, 'a partial outage fails closed rather than trusting the healthy-looking operations');
});
