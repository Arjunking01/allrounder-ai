// C.1 correctness audit: evidence contract, exhaustive recovery mapping, idempotent step binding. MOCKED execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { evaluateEvidence, taskStateEffect, LEASE_MS, TRANSITIONS } from '../src/lib/agents/mission-machine.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { TaskStore, MemoryAdapter, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { setSession } from '../api/_lib/auth.js';
import missionsRoute from '../api/missions.js';
const mkTask = async (ts, owner, state, verification = []) => { const t = { id: `task-${Math.random().toString(36).slice(2)}`, request: 'r', category: 'data', risk: 'low', agents: ['core'], plan: [], state, budget: {}, approvals: [], warnings: [], history: [], createdAt: Date.now(), explanation: 'x', verification }; await ts.createTask(owner, t); return t.id; };
const toVerifying = async (ms, m) => { for (const s of ['planned', 'queued', 'running', 'verifying']) await ms.transition('s1', m.id, s); };
const V = (...st) => st.map((status, i) => ({ agent: `a${i}`, status }));

for (const [name, ver, kind] of [['empty verification', [], 'core_unverified'], ['all PASS', V('PASS', 'PASS'), 'core_verified'], ['FAIL', V('PASS', 'FAIL'), 'blocked'], ['CONFLICT', V('PASS', 'CONFLICT'), 'blocked'], ['NOT TESTED', V('PASS', 'NOT TESTED'), 'core_unverified'], ['IMPLEMENTED, NOT VERIFIED (proposal)', V('IMPLEMENTED, NOT VERIFIED'), 'core_unverified'], ['mixed unverified+FAIL', V('NOT TESTED', 'FAIL'), 'blocked']])
  test(`evidence contract: ${name} → ${kind}`, () => assert.equal(evaluateEvidence([{ id: 't', verification: ver }]).kind, kind));

test('server enforces: unverified completion needs explicit acknowledgement and is NEVER labelled core_verified; FAIL can never complete', async () => {
  const ts = new TaskStore(new MemoryAdapter()), ms = new MissionStore(ts);
  const a = await ms.create('s1', { title: 'a' }); await toVerifying(ms, a); await ms.linkTask('s1', a.id, await mkTask(ts, 's1', 'completed', V('IMPLEMENTED, NOT VERIFIED')));
  await assert.rejects(ms.transition('s1', a.id, 'completed'), e => e.code === 'evidence_insufficient'); const done = await ms.transition('s1', a.id, 'completed', { acknowledgeUnverified: true }); assert.equal(done.verification.kind, 'core_unverified'); assert.ok(done.verification.unverified.length);
  const b = await ms.create('s1', { title: 'b' }); await toVerifying(ms, b); await ms.linkTask('s1', b.id, await mkTask(ts, 's1', 'completed', V('FAIL'))); await assert.rejects(ms.transition('s1', b.id, 'completed', { acknowledgeUnverified: true }), e => e.code === 'verification_failed');
  const c = await ms.create('s1', { title: 'c' }); await toVerifying(ms, c); await ms.linkTask('s1', c.id, await mkTask(ts, 's1', 'completed', [])); await assert.rejects(ms.transition('s1', c.id, 'completed'), e => e.code === 'evidence_insufficient');
  const d = await ms.create('s1', { title: 'd' }); await toVerifying(ms, d); await ms.linkTask('s1', d.id, await mkTask(ts, 's1', 'completed', V('PASS'))); assert.equal((await ms.transition('s1', d.id, 'completed')).verification.kind, 'core_verified');
});

// ---- exhaustive recovery mapping ----
const TASK_STATES = ['created', 'planned', 'awaiting_approval', 'running', 'verifying', 'completed', 'failed', 'blocked', 'cancelled', 'requires_user_input', 'totally_unknown'];
const EXPECT = { created: 'queued', planned: 'queued', awaiting_approval: 'awaiting_approval', running: 'needs_attention', verifying: 'needs_attention', completed: 'verifying', failed: 'failed', blocked: 'needs_attention', cancelled: 'needs_attention', requires_user_input: 'needs_attention', totally_unknown: 'needs_attention' };
for (const ts_ of TASK_STATES) test(`recovery: linked task "${ts_}" → mission ${EXPECT[ts_]} (never silently queues approval/input waits)`, async () => {
  const ts = new TaskStore(new MemoryAdapter()), ms = new MissionStore(ts); const now = Date.now(); const m = await ms.create('s1', { title: 'r' });
  for (const s of ['planned', 'queued']) await ms.transition('s1', m.id, s); await ms.transition('s1', m.id, 'running', { now: now - LEASE_MS * 3 }); await ms.linkTask('s1', m.id, await mkTask(ts, 's1', ts_));
  await ms.recover('s1', { now }); assert.equal((await ms.get('s1', m.id)).state, EXPECT[ts_]);
});
test('recovery: a linked task that vanished is ambiguous → needs_attention; every CORE task state has an explicit effect', async () => {
  const ts = new TaskStore(new MemoryAdapter()), ms = new MissionStore(ts); const m = await ms.create('s1', { title: 'g' }); for (const s of ['planned', 'queued']) await ms.transition('s1', m.id, s); await ms.transition('s1', m.id, 'running', { now: 1 });
  await ms.mutate('s1', m.id, mm => { mm.linkedTasks.push({ taskId: 'task-gone' }); return mm; }); await ms.recover('s1', { now: Date.now() }); assert.equal((await ms.get('s1', m.id)).state, 'needs_attention');
  for (const s of ['created', 'planned', 'awaiting_approval', 'completed', 'failed', 'blocked', 'cancelled', 'requires_user_input']) assert.notEqual(taskStateEffect(s), 'ambiguous', s); // explicit effect, not the default
  for (const s of ['running', 'verifying', 'totally_unknown']) assert.equal(taskStateEffect(s), 'ambiguous', s);
  assert.ok(TRANSITIONS.running.includes('awaiting_approval'));
});

// ---- idempotent step binding ----
test('step binding: same step→same task is idempotent; second task on a step and one task on two steps are refused', async () => {
  const ts = new TaskStore(new MemoryAdapter()), ms = new MissionStore(ts); const m = await ms.create('s1', { title: 'b', steps: ['one', 'two'] }); for (const s of ['planned', 'queued']) await ms.transition('s1', m.id, s);
  const t1 = await mkTask(ts, 's1', 'planned'), t2 = await mkTask(ts, 's1', 'planned'); const [s1, s2] = (await ms.get('s1', m.id)).steps.map(x => x.id);
  await ms.bindStepTask('s1', m.id, s1, t1); const again = await ms.bindStepTask('s1', m.id, s1, t1); assert.equal(again.linkedTasks.length, 1); assert.equal(again.steps[0].status, 'bound');
  await assert.rejects(ms.bindStepTask('s1', m.id, s1, t2), e => e.code === 'step_already_bound'); await assert.rejects(ms.bindStepTask('s1', m.id, s2, t1), e => e.code === 'task_already_bound'); await assert.rejects(ms.bindStepTask('s1', m.id, 'nope', t2), e => e.code === 'step_not_found');
});
test('step binding: concurrent identical binds create exactly one link; foreign-session task and paused/terminal missions are refused', async () => {
  const ts = new TaskStore(new MemoryAdapter()), ms = new MissionStore(ts); const m = await ms.create('s1', { title: 'c', steps: ['one'] }); for (const s of ['planned', 'queued']) await ms.transition('s1', m.id, s); const sid = (await ms.get('s1', m.id)).steps[0].id;
  const t = await mkTask(ts, 's1', 'planned'); await Promise.allSettled([ms.bindStepTask('s1', m.id, sid, t), ms.bindStepTask('s1', m.id, sid, t), ms.bindStepTask('s1', m.id, sid, t)]); assert.equal((await ms.get('s1', m.id)).linkedTasks.length, 1);
  await assert.rejects(ms.bindStepTask('s1', m.id, sid, await mkTask(ts, 's2', 'planned')), e => e.code === 'task_not_found');
  await ms.transition('s1', m.id, 'paused'); await assert.rejects(ms.bindStepTask('s1', m.id, sid, t), e => e.code === 'mission_not_active');
});
test('API: bind_step and acknowledgeUnverified round trip with proper statuses', async () => {
  process.env.SESSION_SECRET = 'c1-secret'; const store = new TaskStore(new MemoryAdapter()); setTaskStoreForTests(store);
  const r0 = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r0); const ck = r0.headers['Set-Cookie'].split(';')[0];
  const call = async body => { const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader() {} }; await missionsRoute(Object.assign(new EventEmitter(), { method: 'POST', body, query: {}, headers: { cookie: ck } }), res); return res; };
  const owner = (await store.a.list('session', 1)).length; const create = await call({ action: 'create', mission: { title: 'x', steps: ['s'] } }); const id = create.data.mission.id; const stepId = create.data.mission.steps[0].id; const own = (await store.a.get(`mission:${id}`)).value.owner;
  const tid = await mkTask(store, own, 'completed', V('NOT TESTED')); for (const s of ['planned', 'queued']) await call({ action: 'transition', id, to: s });
  assert.equal((await call({ action: 'bind_step', id, stepId, taskId: tid })).statusCode, 200); assert.equal((await call({ action: 'bind_step', id, stepId, taskId: 'task-x' })).statusCode, 404);
  for (const s of ['running', 'verifying']) await call({ action: 'transition', id, to: s }); const no = await call({ action: 'transition', id, to: 'completed' }); assert.equal(no.statusCode, 409); assert.equal(no.data.code, 'evidence_insufficient');
  const yes = await call({ action: 'transition', id, to: 'completed', acknowledgeUnverified: true }); assert.equal(yes.statusCode, 200); assert.equal(yes.data.mission.verification.kind, 'core_unverified');
});
