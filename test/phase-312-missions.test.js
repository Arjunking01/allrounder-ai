// Phase C backend: state machine, durable store, ownership, evidence guards, recovery. MOCKED execution (no provider calls). FileAdapter used for real persistence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MISSION_STATES, TRANSITIONS, canTransition, applyTransition, newMission, MAX_RETRIES, LEASE_MS, taskStateEffect } from '../src/lib/agents/mission-machine.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { TaskStore, MemoryAdapter, FileAdapter, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { setSession } from '../api/_lib/auth.js';
import missionsRoute from '../api/missions.js';

const mkTask = async (ts, owner, state, extra = {}) => { const t = { id: `task-${Math.random().toString(36).slice(2)}`, request: 'do it', category: 'data', risk: 'low', agents: ['core'], plan: [], state, budget: {}, approvals: [], warnings: [], history: [], createdAt: Date.now(), explanation: 'x', verification: [], ...extra }; await ts.createTask(owner, t); return t.id; };
const mk = async (ms, owner = 's1', input = { title: 'T', objective: 'O', steps: ['a', 'b'] }) => ms.create(owner, input);
const to = (ms, id, s, o = 's1', opts) => ms.transition(o, id, s, opts);

test('graph: every state listed, terminals have no exits, all targets valid', () => {
  assert.deepEqual(Object.keys(TRANSITIONS).sort(), [...MISSION_STATES].sort()); for (const [f, ts] of Object.entries(TRANSITIONS)) for (const t of ts) assert.ok(MISSION_STATES.includes(t), `${f}→${t}`);
  assert.deepEqual(TRANSITIONS.completed, []); assert.deepEqual(TRANSITIONS.cancelled, []);
});
test('illegal transitions rejected (draft→running, completed→anything, paused→running)', () => {
  const m = newMission('o', { title: 'x' }); assert.throws(() => applyTransition(m, 'running'), e => e.code === 'illegal_transition'); assert.throws(() => applyTransition(m, 'nope'), e => e.code === 'unknown_state');
  assert.equal(canTransition('paused', 'running'), false); assert.equal(canTransition('completed', 'queued'), false); assert.equal(canTransition('paused', 'queued'), true);
});
test('create → persist → get; ownership isolation between sessions', async () => {
  const ts = new TaskStore(new MemoryAdapter()), ms = new MissionStore(ts); const m = await mk(ms); assert.equal(m.state, 'draft'); assert.equal((await ms.get('s1', m.id)).title, 'T');
  assert.equal(await ms.get('s2', m.id), null); assert.equal((await ms.list('s2')).length, 0); await assert.rejects(to(ms, m.id, 'planned', 's2'), e => e.code === 'not_found');
});
test('secrets in mission input are redacted before persistence', async () => {
  const ms = new MissionStore(new TaskStore(new MemoryAdapter())); const m = await ms.create('s1', { title: 'k', objective: 'use sk-abcdefghijklmnopqrstuvwx1234 now', steps: ['x'] }); assert.ok(!JSON.stringify(await ms.get('s1', m.id)).includes('sk-abcdefghijklmnopqrstuvwx1234'));
});
test('full happy path with REAL evidence: queued → running(lease) → verifying → completed only with a completed linked CORE task', async () => {
  const ts = new TaskStore(new MemoryAdapter()), ms = new MissionStore(ts); const m = await mk(ms);
  await to(ms, m.id, 'planned'); await to(ms, m.id, 'queued'); const r = await to(ms, m.id, 'running'); assert.ok(r.lease.until > Date.now()); await to(ms, m.id, 'verifying');
  await assert.rejects(to(ms, m.id, 'completed'), e => e.code === 'evidence_missing'); // nothing linked, no attestation
  const tid = await mkTask(ts, 's1', 'running'); await ms.linkTask('s1', m.id, tid); await assert.rejects(to(ms, m.id, 'completed'), e => /not completed/.test(e.message)); // linked task still running
  await ts.mutateTask('s1', tid, t => { t.state = 'completed'; t.verification = [{ agent: 'verification', status: 'PASS' }]; }); const done = await to(ms, m.id, 'completed'); assert.equal(done.verification.kind, 'core_verified');
});
test('a failed verification on a linked task blocks completion; user attestation is labelled and separate', async () => {
  const ts = new TaskStore(new MemoryAdapter()), ms = new MissionStore(ts); const m = await mk(ms); for (const s of ['planned', 'queued', 'running', 'verifying']) await to(ms, m.id, s);
  const tid = await mkTask(ts, 's1', 'completed', { verification: [{ agent: 'x', status: 'FAIL' }] }); await ms.linkTask('s1', m.id, tid); await assert.rejects(to(ms, m.id, 'completed'), e => e.code === 'verification_failed');
  const m2 = await mk(ms); for (const s of ['planned', 'queued', 'running', 'verifying']) await to(ms, m2.id, s); const d = await to(ms, m2.id, 'completed', 's1', { attestation: true }); assert.equal(d.verification.kind, 'user_attested');
});
test('cannot link a task from another session or a nonexistent task', async () => {
  const ts = new TaskStore(new MemoryAdapter()), ms = new MissionStore(ts); const m = await mk(ms); const other = await mkTask(ts, 's2', 'completed'); await assert.rejects(ms.linkTask('s1', m.id, other), e => e.code === 'task_not_found'); await assert.rejects(ms.linkTask('s1', m.id, 'task-nope'), e => e.code === 'task_not_found');
});
test('pause / resume / cancel; terminal missions cannot be changed or linked', async () => {
  const ts = new TaskStore(new MemoryAdapter()), ms = new MissionStore(ts); const m = await mk(ms); for (const s of ['planned', 'queued', 'running']) await to(ms, m.id, s);
  assert.equal((await to(ms, m.id, 'paused')).lease, null); assert.equal((await to(ms, m.id, 'queued')).state, 'queued'); await to(ms, m.id, 'cancelled'); await assert.rejects(to(ms, m.id, 'queued'), e => e.code === 'illegal_transition');
  const tid = await mkTask(ts, 's1', 'planned'); await assert.rejects(ms.linkTask('s1', m.id, tid), e => e.code === 'mission_terminal');
});
test('waiting_for_external_service and bounded retry: failed → queued at most MAX_RETRIES times', async () => {
  const ms = new MissionStore(new TaskStore(new MemoryAdapter())); const m = await mk(ms); for (const s of ['planned', 'queued', 'waiting_for_external_service', 'queued', 'running']) await to(ms, m.id, s);
  for (let i = 1; i <= MAX_RETRIES; i++) { await to(ms, m.id, 'failed', 's1', { error: 'boom' }); assert.equal((await to(ms, m.id, 'queued')).retryCount, i); await to(ms, m.id, 'running'); }
  await to(ms, m.id, 'failed'); await assert.rejects(to(ms, m.id, 'queued'), e => e.code === 'retry_limit');
});
test('concurrent identical start (two executors): exactly one wins the lease, the other is refused', async () => {
  const ms = new MissionStore(new TaskStore(new MemoryAdapter())); const m = await mk(ms); await to(ms, m.id, 'planned'); await to(ms, m.id, 'queued');
  const r = await Promise.allSettled([ms.transition('s1', m.id, 'running', { leaseHolder: 'A' }), ms.transition('s1', m.id, 'running', { leaseHolder: 'B' })]); assert.equal(r.filter(x => x.status === 'fulfilled').length, 1); assert.ok(r.some(x => x.status === 'rejected' && x.reason.code === 'illegal_transition')); assert.equal((await ms.get('s1', m.id)).history.filter(h => h.to === 'running').length, 1);
});
test('restart recovery: expired lease reconciles against linked tasks and NEVER re-executes', async () => {
  const ts = new TaskStore(new MemoryAdapter()), ms = new MissionStore(ts); const now = Date.now(); const stale = async (tasks) => { const m = await mk(ms); for (const s of ['planned', 'queued']) await to(ms, m.id, s); await ms.transition('s1', m.id, 'running', { now: now - LEASE_MS * 2 }); for (const t of tasks) await ms.linkTask('s1', m.id, t); return m.id; };
  const a = await stale([]), b = await stale([await mkTask(ts, 's1', 'running')]), c = await stale([await mkTask(ts, 's1', 'completed')]), d = await stale([await mkTask(ts, 's1', 'failed')]), e = await stale([await mkTask(ts, 's1', 'planned')]);
  const live = await mk(ms); for (const s of ['planned', 'queued', 'running']) await to(ms, live.id, s);
  const rep = await ms.recover('s1', { now }); const st = async id => (await ms.get('s1', id)).state;
  assert.equal(await st(a), 'queued'); assert.equal(await st(b), 'needs_attention'); assert.equal(await st(c), 'verifying'); assert.equal(await st(d), 'failed'); assert.equal(await st(e), 'queued'); assert.equal(await st(live.id), 'running'); // fresh lease untouched
  assert.ok(rep.find(x => x.id === b).reason.match(/side effect/)); assert.equal((await ms.recover('s1', { now })).filter(x => x.to !== x.from).length, 0); // idempotent
});
test('recovery is isolated per session', async () => {
  const ts = new TaskStore(new MemoryAdapter()), ms = new MissionStore(ts); const m = await mk(ms, 's1'); for (const s of ['planned', 'queued']) await to(ms, m.id, s); await ms.transition('s1', m.id, 'running', { now: 1000 });
  assert.deepEqual(await ms.recover('s2'), []); assert.equal((await ms.get('s1', m.id)).state, 'running');
});
test('FileAdapter persistence: a NEW store instance (simulated restart) sees missions, history and checkpoints', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ms-')); const a1 = new MissionStore(new TaskStore(new FileAdapter(dir))); const m = await mk(a1); await to(a1, m.id, 'planned'); await a1.addCheckpoint('s1', m.id, 'after plan');
  const a2 = new MissionStore(new TaskStore(new FileAdapter(dir))); const got = await a2.get('s1', m.id); assert.equal(got.state, 'planned'); assert.equal(got.checkpoints[0].note, 'after plan'); assert.equal(got.history.length, 2); assert.equal(a2.storageReport().durable, true); assert.notEqual(a2.storageReport().scope, 'global'); await rm(dir, { recursive: true, force: true });
});
test('MemoryAdapter limits are reported honestly', () => { const r = new MissionStore(new TaskStore(new MemoryAdapter())).storageReport(); assert.equal(r.durable, false); assert.match(r.note, /NOT durable/); });
test('local mission import is idempotent and never needs the local copy removed', async () => {
  const ms = new MissionStore(new TaskStore(new MemoryAdapter())); const i1 = await ms.create('s1', { title: 'L', steps: ['x'], migratedFrom: 'local:abc' }); assert.equal(i1.migratedFrom, 'local:abc'); await assert.rejects(ms.create('s1', { title: 'L', migratedFrom: 'local:abc' }), e => e.code === 'already_imported');
});
test('taskStateEffect mapping is explicit; unknown task states are treated as ambiguous', () => { assert.equal(taskStateEffect('completed'), 'verified_candidate'); assert.equal(taskStateEffect('running'), 'ambiguous'); assert.equal(taskStateEffect('weird'), 'ambiguous'); });

// ---- API route ----
const login = () => { const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r); return r.headers['Set-Cookie'].split(';')[0]; };
async function call(method, body, query, cookie) { const res = { statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader() {} }; await missionsRoute(Object.assign(new EventEmitter(), { method, body, query, headers: cookie === null ? {} : { cookie: cookie || login() } }), res); return res; }
test('API: unauthenticated → 401; unknown action → 400; create/list/transition/export round trip with cookie', async () => {
  process.env.SESSION_SECRET = 'mission-secret'; setTaskStoreForTests(new TaskStore(new MemoryAdapter())); const ck = login();
  assert.equal((await call('GET', undefined, {}, null)).statusCode, 401); assert.equal((await call('POST', { action: 'bogus' }, {}, ck)).statusCode, 400);
  const c = await call('POST', { action: 'create', mission: { title: 'API', steps: ['one'] } }, {}, ck); assert.equal(c.statusCode, 201); const id = c.data.mission.id; assert.equal(c.data.mission._version, undefined);
  assert.equal((await call('POST', { action: 'transition', id, to: 'running' }, {}, ck)).statusCode, 409); assert.equal((await call('POST', { action: 'transition', id, to: 'planned' }, {}, ck)).data.mission.state, 'planned');
  assert.equal((await call('GET', undefined, {}, ck)).data.missions.length, 1); assert.equal((await call('GET', undefined, { export: '1' }, ck)).data.missions[0].id, id); assert.ok((await call('GET', undefined, {}, ck)).data.storage.note);
  assert.equal((await call('GET', undefined, { id }, login())).statusCode, 404); // a different session cannot read it
  assert.equal((await call('POST', { action: 'transition', id, to: 'completed' }, {}, ck)).statusCode, 409); // illegal from planned
});
test('API: the frontend cannot complete a mission without backend evidence (even via direct call)', async () => {
  setTaskStoreForTests(new TaskStore(new MemoryAdapter())); const ck = login(); const id = (await call('POST', { action: 'create', mission: { title: 'x' } }, {}, ck)).data.mission.id;
  for (const s of ['planned', 'queued', 'running', 'verifying']) await call('POST', { action: 'transition', id, to: s }, {}, ck);
  const r = await call('POST', { action: 'transition', id, to: 'completed' }, {}, ck); assert.equal(r.statusCode, 409); assert.equal(r.data.code, 'evidence_missing');
});
