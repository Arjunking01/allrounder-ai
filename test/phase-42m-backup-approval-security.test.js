// Phase 4.2m — P0: backup restoration must never reactivate pending execution authority. ENVIRONMENT: MemoryAdapter + mocked model gateway; every flow goes through the REAL HTTP handlers
// (GET/POST /api/missions storage actions, /api/core-task, /api/core-action) — not only importMetadata().
// Real route boundaries: a genuine awaiting_approval task is created through POST /api/core-task, exported, "restored" into a fresh
// store via importMetadata, and the restored instance must NOT reissue (GET /api/core-task) or execute (POST /api/core-action) the approval.
// Includes the negative control: writing the same record directly (bypassing import validation) DOES reproduce the vulnerability surface,
// proving the route-level regression test detects the flaw if the import protection is removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import taskHandler from '../api/core-task.js';
import missionsRoute from '../api/missions.js';
import actionHandler from '../api/core-action.js';
import { setSession, getSessionInfo } from '../api/_lib/auth.js';
import { TaskStore, MemoryAdapter, setTaskStoreForTests, getTaskStore } from '../api/_lib/task-store.js';
import { checksumRecords } from '../api/_lib/store-backup.js';

const root = mkdtempSync(join(tmpdir(), 'arai-ws42m-')); mkdirSync(join(root, 'src')); writeFileSync(join(root, 'src/a.js'), 'export const add = (a, b) => a + b;\n');
const ENV = { SESSION_SECRET: 'test-secret-phase-42m-abcdefghijklm', APP_PASSWORD: 'pw-for-tests', LOGIN_FAILURE_DELAY_MS: '0', FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_MODELS: 'demo-model', WORKSPACE_ROOTS: `proj=${root}` };
Object.assign(process.env, { SESSION_SECRET: ENV.SESSION_SECRET, APP_PASSWORD: ENV.APP_PASSWORD, LOGIN_FAILURE_DELAY_MS: '0' });
async function withEnv(values, fn) { const prev = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]])); Object.assign(process.env, values); try { return await fn(); } finally { for (const [k, v] of Object.entries(prev)) v === undefined ? delete process.env[k] : (process.env[k] = v); } }
const cookieOf = res => res.headers['Set-Cookie'].split(';')[0];
const newCookie = () => { const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r); return cookieOf(r); };
const sidOf = cookie => getSessionInfo({ headers: { cookie } }).sid;
const mkreq = (method, body, cookie, query) => Object.assign(new EventEmitter(), { method, body, query, headers: { ...(cookie ? { cookie } : {}) } });
const mkres = () => ({ headers: {}, statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader(n, v) { this.headers[n] = v; } });
async function call(handler, method, body, { cookie, f, query } = {}) { const r = mkreq(method, body, cookie, query); const s = mkres(); const o = global.fetch; if (f) global.fetch = f; try { return await withEnv(ENV, () => handler(r, s)); } finally { global.fetch = o; } }
const fresh = () => { const s = new TaskStore(new MemoryAdapter()); setTaskStoreForTests(s); return s; };
const GOOD = { planning: { objective: 'o', recommendation: 'r', verificationCriteria: ['v'] }, research: { findings: [{ claim: 'c', status: 'inferred', source: 'https://docs.example' }], summary: 's' }, coding: { changes: [{ file: 'src/a.js', summary: 's', diff: '--- a\n+++ b' }], tests: ['t'], risks: ['r'] } };
const okRes = content => new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 100 } }), { status: 200 });
function provider() { const calls = []; const f = async (url, init) => { if (String(url).endsWith('/models')) return new Response('{}', { status: 404 }); const body = JSON.parse(init.body); calls.push(body); const sys = body.messages[0].content; const which = sys.includes('objective') ? 'planning' : sys.includes('findings') ? 'research' : sys.includes('changes') ? 'coding' : 'core'; return okRes(JSON.stringify(GOOD[which])); }; f.calls = calls; return f; }
let n = 0; const key = () => `p42m-key-${++n}-abcdefgh`;
const submit = (body, o) => call(taskHandler, 'POST', { request: 'implement a function that adds two numbers', idempotencyKey: key(), ...body }, o);
const act = (body, o) => call(actionHandler, 'POST', body, o);

async function awaitingTask() { const store = fresh(); const c = newCookie(); const f = provider(); const r = await submit({ workspace: { id: 'proj', files: ['src/a.js'] } }, { cookie: c, f }); assert.equal(r.statusCode, 200, JSON.stringify(r.data)); const t = r.data.task; assert.equal(t.state, 'awaiting_approval'); assert.equal(t.approvalRequests.length, 1); return { store, c, f, t, ap: t.approvalRequests[0], sid: sidOf(c) }; }
const getTaskStoreForRead = () => getTaskStore();

const storage = (method, body, query, cookie) => call(missionsRoute, method, body, { cookie, query });
const exportVia = async c => { const r = await storage('GET', undefined, { storage_export: '1' }, c); assert.equal(r.statusCode, 200); return r.data; };
/** Full product flow into a FRESH store: preview -> apply (confirmed). Returns { pv, ap, store2 }. */
async function restoreVia(bundle, c) { const store2 = fresh(); const pv = await storage('POST', { action: 'storage_import_preview', bundle }, {}, c); const ap = await storage('POST', { action: 'storage_import_apply', bundle, confirm: true, previewToken: pv.data?.preview?.previewToken }, {}, c); return { pv, ap, store2 }; }
const reseal = (bundle, records) => { const rs = records.map(r => ({ version: 1, ...r })).sort((x, y) => (x.key < y.key ? -1 : 1)); return { ...bundle, records: rs, count: rs.length, sha256: checksumRecords(rs) }; };
const taskRec = (bundle, id) => structuredClone(bundle.records.find(r => r.key === `task:${id}`));
const expectNoExec = async (c, f, t, ap, tokenOverride) => { const before = f.calls.length; const a = await act({ action: 'approve', taskId: t.id, approvalId: ap.id, token: tokenOverride || ap.token }, { cookie: c, f }); assert.notEqual(a.statusCode, 200, `must not execute: ${JSON.stringify(a.data)}`); assert.equal(f.calls.length, before, 'no provider call (nothing executed)'); return a; };

test('[MOCKED] P0 via HTTP: export -> preview reports the exclusion -> apply -> the restored store cannot look up, re-sign or execute the pending approval (any session)', async () => {
  const { store, c, f, t, ap, sid } = await awaitingTask();
  await store.a.putIfAbsent(`notif:${sid}:n1`, { id: 'n1', event: 'completed', at: 1, readAt: null, title: 'Done: kept', body: 'inert', severity: 'success' }); // an inert record that SHOULD restore
  const bundle = await exportVia(c); assert.ok(bundle.records.some(r => r.key === `task:${t.id}`), 'the genuine awaiting task is in the export');
  const { pv, ap: applied } = await restoreVia(bundle, c);
  assert.equal(pv.statusCode, 200); assert.equal(pv.data.preview.ok, true);
  const reasons = pv.data.preview.excluded.map(x => x.reason).sort();
  assert.deepEqual(pv.data.preview.excluded.find(x => x.key === `task:${t.id}`), { key: `task:${t.id}`, reason: 'task_pending_approval_not_restored' }, 'the preview names the excluded task');
  assert.ok(reasons.includes('idem_task_not_restored'), 'the idempotency claim that points at the excluded task is excluded too: ' + reasons);
  assert.equal(applied.statusCode, 200, JSON.stringify(applied.data)); assert.equal(applied.data.result.status, 'imported');
  assert.deepEqual(applied.data.result.excluded, pv.data.preview.excluded, 'apply reports exactly what the preview promised');
  const live = getTaskStoreForRead(); assert.equal(await live.a.get(`task:${t.id}`), null, 'excluded task is never written, never rewritten to completed/verified');
  assert.ok(await live.a.get(`notif:${sid}:n1`), 'inert records still restore');
  // original session AND a different session: no lookup, no re-signed token, no execution
  for (const ck of [c, newCookie()]) {
    const g = await call(taskHandler, 'GET', undefined, { cookie: ck, query: { id: t.id } }); assert.equal(g.statusCode, 404);
    await expectNoExec(ck, f, t, ap);
  }
});

test('[MOCKED] P0 replay: a PRE-approval backup restored into a store with no nonce markers cannot re-run an approval that was already executed', async () => {
  const { store, c, f, t, ap } = await awaitingTask();
  const before = await exportVia(c); // pending approval, nonce not yet consumed
  const a = await act({ action: 'approve', taskId: t.id, approvalId: ap.id, token: ap.token }, { cookie: c, f }); assert.equal(a.statusCode, 200); // executed once, nonce consumed in THIS store
  assert.ok(await store.a.get(`nonce:${JSON.parse(Buffer.from(ap.token.split('.')[0], 'base64url').toString()).n}`), 'consumption marker exists in the original store');
  assert.ok(!before.records.some(r => r.key.startsWith('nonce:')), 'nonce: markers are never exported');
  await restoreVia(before, c); // fresh store: the consumption marker is gone
  const callsBefore = f.calls.length;
  const g = await call(taskHandler, 'GET', undefined, { cookie: c, query: { id: t.id } }); assert.equal(g.statusCode, 404, 'the stale pending approval was not resurrected');
  await expectNoExec(c, f, t, ap); assert.equal(f.calls.length, callsBefore);
});

test('[MOCKED] consumed / rejected / expired / cancelled approval history restores byte-for-byte and is inert (old tokens never work)', async () => {
  const mk = async () => awaitingTask();
  // consumed
  let w = await mk(); const ok = await act({ action: 'approve', taskId: w.t.id, approvalId: w.ap.id, token: w.ap.token }, { cookie: w.c, f: w.f }); assert.equal(ok.statusCode, 200);
  // rejected
  const w2 = await mk(); const rj = await act({ action: 'reject', taskId: w2.t.id, approvalId: w2.ap.id, token: w2.ap.token }, { cookie: w2.c, f: w2.f }); assert.ok([200, 409].includes(rj.statusCode), JSON.stringify(rj.data));
  // cancelled (user cancels the task: pending approvals become 'cancelled')
  const w3 = await mk(); const cn = await act({ action: 'cancel', taskId: w3.t.id }, { cookie: w3.c, f: w3.f }); assert.equal(cn.statusCode, 200);
  // expired (real lazy-expiry path)
  const w4 = await mk(); await w4.store.mutateTask(w4.sid, w4.t.id, x => { for (const a of x.approvals) a.expiresAt = Date.now() - 1000; });
  const ex = await act({ action: 'approve', taskId: w4.t.id, approvalId: w4.ap.id, token: w4.ap.token }, { cookie: w4.c, f: w4.f }); assert.equal(ex.statusCode, 410);
  for (const [label, x] of [['consumed', w], ['rejected', w2], ['cancelled', w3], ['expired', w4]]) {
    const before = await x.store.getTask(x.sid, x.t.id); assert.ok(before.approvals.every(a => a.status !== 'pending'), `${label}: no pending approval remains`);
    setTaskStoreForTests(x.store); const bundle = await exportVia(x.c); const r = await restoreVia(bundle, x.c);
    assert.equal(r.ap.statusCode, 200, `${label}: ${JSON.stringify(r.ap.data)}`); assert.ok(!r.ap.data.result.excluded.some(e => e.key === `task:${x.t.id}`), `${label}: history is not excluded`);
    const live = getTaskStoreForRead(); const restored = await live.getTask(x.sid, x.t.id); assert.equal(restored.approvals[0].status, before.approvals[0].status, `${label}: status preserved exactly`);
    const g = await call(taskHandler, 'GET', undefined, { cookie: x.c, query: { id: x.t.id } }); assert.equal(g.statusCode, 200); assert.ok(g.data.task.approvalRequests.every(q => q.status !== 'pending' && !q.token), `${label}: no token is issued for history`);
    await expectNoExec(x.c, x.f, x.t, x.ap);
  }
});

test('[MOCKED] tampered pending approvals inside a RESEALED bundle (valid checksum): changed tool/args/id/scope/nonce/reason/expiry all stay excluded; a pending->consumed flip restores as inert history that cannot be approved', async () => {
  const { store, c, f, t, ap } = await awaitingTask();
  const bundle = await exportVia(c); const base = taskRec(bundle, t.id); const others = bundle.records.filter(r => r.key !== `task:${t.id}`);
  const now = Date.now();
  const mutations = [{ toolId: 'workspace.delete_file' }, { args: { workspace: 'proj', file: '../../etc/passwd' } }, { id: 'apr-0123456789abcdef' }, { scope: 'workspace.delete_file@proj' }, { nonce: 'z'.repeat(32) }, { reason: 'x'.repeat(190) }, { expiresAt: now + 3650 * 86400_000 }, { expiresAt: now + 60_000 }];
  for (const over of mutations) {
    const rec = structuredClone(base); Object.assign(rec.value.task.approvals[0], over, { status: 'pending' });
    const b = reseal(bundle, [...others, rec]); const { pv, ap: applied } = await restoreVia(b, c);
    assert.ok(pv.data.preview.excluded.some(x => x.key === `task:${t.id}` && x.reason === 'task_pending_approval_not_restored'), JSON.stringify(over));
    assert.equal(applied.statusCode, 200, JSON.stringify(over)); assert.equal(await getTaskStoreForRead().a.get(`task:${t.id}`), null, `never written: ${JSON.stringify(over)}`);
    await expectNoExec(c, f, t, { ...ap, id: over.id || ap.id });
  }
  const flipped = structuredClone(base); flipped.value.task.approvals[0].status = 'consumed'; // attacker marks it consumed: it restores as history ...
  const r = await restoreVia(reseal(bundle, [...others, flipped]), c); assert.equal(r.ap.statusCode, 200);
  await expectNoExec(c, f, t, ap); // ... but a consumed approval cannot be approved
});

test('[MOCKED] crafted task/approval records fail closed through the HTTP apply route (400, nothing written): bad shape, identity, owner, approval fields, nonce, args', async () => {
  const { c, t, sid } = await awaitingTask(); const bundle = await exportVia(c); const base = taskRec(bundle, t.id); const others = bundle.records.filter(r => r.key !== `task:${t.id}`);
  const good = base.value.task.approvals[0];
  const mut = fn => { const r = structuredClone(base); fn(r); return r; };
  const cases = [
    ['task_approval_invalid', mut(r => { r.value.task.approvals = 'nope'; })],
    ['task_approval_invalid', mut(r => { r.value.task.approvals = ['not-an-object']; })],
    ['task_approval_invalid', mut(r => { r.value.task.approvals[0] = { ...good, id: 'not-an-approval-id' }; })],
    ['task_approval_invalid', mut(r => { r.value.task.approvals[0] = { ...good, taskId: 'other-task' }; })],
    ['task_approval_invalid', mut(r => { r.value.task.approvals[0] = { ...good, status: 'approved-by-me' }; })],
    ['task_approval_invalid', mut(r => { r.value.task.approvals[0] = { ...good, nonce: 5 }; })],
    ['task_approval_invalid', mut(r => { delete r.value.task.approvals[0].nonce; })],
    ['task_approval_invalid', mut(r => { r.value.task.approvals[0] = { ...good, args: 'rm -rf /' }; })],
    ['task_approval_invalid', mut(r => { r.value.task.approvals.push(structuredClone(r.value.task.approvals[0])); })], // duplicate approval id
    ['task_identity', mut(r => { r.value.task.id = 'task-someone-else'; })],
    ['task_invalid', mut(r => { r.value.task = 'garbage'; })],
    ['task_invalid', mut(r => { r.value.owner = 'x'.repeat(24); })],
  ];
  for (const [code, rec] of cases) {
    const b = reseal(bundle, [...others, rec]); const store2 = fresh();
    const ap = await storage('POST', { action: 'storage_import_apply', bundle: b, confirm: true }, {}, c);
    assert.equal(ap.statusCode, 400, `${code}: ${JSON.stringify(ap.data)}`); assert.equal(ap.data.result.status, 'rejected');
    assert.ok(ap.data.result.problems.some(p => p === code || (code === 'task_invalid' && p === 'record_ownership_mismatch')), `${code}: ${ap.data.result.problems}`);
    assert.equal((await store2.a.list('', 100, { after: '' })).length, 0, 'a rejected import writes nothing'); void sid;
  }
});

test('[MOCKED] NEGATIVE CONTROL (isolated, in-memory, mocked gateway): planting the exported task record directly — protection bypassed — reproduces the vulnerability surface, proving the regression tests detect it', async () => {
  const { store, c, f, t, ap } = await awaitingTask();
  const rec = await store.a.get(`task:${t.id}`);
  const planted = fresh(); await planted.a.putIfAbsent(`task:${t.id}`, rec.value); // the unprotected "import"
  const g = await call(taskHandler, 'GET', undefined, { cookie: c, query: { id: t.id } });
  assert.equal(g.statusCode, 200); const ap2 = g.data.task.approvalRequests[0]; assert.ok(ap2 && ap2.token, 'without the exclusion the pending approval IS re-signed on read for its owning session');
  const before = f.calls.length; const a = await act({ action: 'approve', taskId: t.id, approvalId: ap.id, token: ap2.token }, { cookie: c, f });
  assert.equal(a.statusCode, 200, JSON.stringify(a.data)); assert.ok(f.calls.length > before, 'and approving it executes through the gateway: this is the flaw the import exclusion closes');
});
