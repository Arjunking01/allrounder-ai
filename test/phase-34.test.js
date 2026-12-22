// Phase 3.3 — sessions, CSRF, manual routing, approval expiry/state consistency, client routing logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import taskHandler from '../api/core-task.js';
import actionHandler from '../api/core-action.js';
import loginHandler from '../api/auth-login.js';
import logoutHandler from '../api/auth-logout.js';
import statusHandler from '../api/auth-status.js';
import modelsHandler from '../api/models.js';
import chatHandler from '../api/chat.js';
import { setSession, getSessionInfo, authenticate, cookieHeader } from '../api/_lib/auth.js';
import { validateRequest } from '../api/_lib/request.js';
import { TaskStore, MemoryAdapter, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { routingSelection, reconcileSelection, fetchModelCatalogue } from '../src/lib/core-client.js';

const root = mkdtempSync(join(tmpdir(), 'arai-ws33-')); mkdirSync(join(root, 'src')); writeFileSync(join(root, 'src/a.js'), 'export const add = (a, b) => a + b;\n');
const ENV = { SESSION_SECRET: 'test-secret-phase-33-abcdefghijklmnop', APP_PASSWORD: 'pw-for-tests', LOGIN_FAILURE_DELAY_MS: '0', FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_MODELS: 'demo-model,other', WORKSPACE_ROOTS: `proj=${root}` };
Object.assign(process.env, { SESSION_SECRET: ENV.SESSION_SECRET, APP_PASSWORD: ENV.APP_PASSWORD, LOGIN_FAILURE_DELAY_MS: '0' });
async function withEnv(values, fn) { const prev = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]])); Object.assign(process.env, values); try { return await fn(); } finally { for (const [k, v] of Object.entries(prev)) v === undefined ? delete process.env[k] : (process.env[k] = v); } }
const cookieOf = res => res.headers['Set-Cookie'].split(';')[0];
const newCookie = () => { const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r); return cookieOf(r); };
const sidOf = cookie => getSessionInfo({ headers: { cookie } }).sid;
const mkreq = (method, body, cookie, extra = {}, query) => Object.assign(new EventEmitter(), { method, body, query, headers: { ...(cookie ? { cookie } : {}), ...(extra.headers || {}) }, ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'headers')) });
const mkres = () => ({ headers: {}, statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader(n, v) { this.headers[n] = v; } });
async function call(handler, method, body, { cookie, headers, f, query } = {}) { const r = mkreq(method, body, cookie, { headers }, query); const s = mkres(); const o = global.fetch; if (f) global.fetch = f; try { await withEnv(ENV, () => handler(r, s)); } finally { global.fetch = o; } return s; }
const fresh = () => { const s = new TaskStore(new MemoryAdapter()); setTaskStoreForTests(s); return s; };
let n = 0; const key = () => `p33-key-${++n}-abcdefgh`;
const GOOD = { planning: { objective: 'o', recommendation: 'r', verificationCriteria: ['v'] }, research: { findings: [{ claim: 'c', status: 'inferred', source: 'https://docs.example' }], summary: 's' }, coding: { changes: [{ file: 'src/a.js', summary: 's', diff: '--- a\n+++ b' }], tests: ['t'], risks: ['r'] } };
const which = sys => (sys.includes('objective') ? 'planning' : sys.includes('findings') ? 'research' : sys.includes('changes') ? 'coding' : 'core');
const okRes = content => new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 100 } }), { status: 200 });
function provider(onChat, catalogue) {
  const calls = [];
  const f = async (url, init) => {
    if (String(url).endsWith('/models')) return catalogue ? new Response(JSON.stringify({ data: catalogue.map(id => ({ id })) }), { status: 200 }) : new Response('{}', { status: 404 });
    const body = JSON.parse(init.body); calls.push(body); return onChat ? onChat(body, init, calls) : okRes(JSON.stringify(GOOD[which(body.messages[0].content)] || GOOD.planning));
  }; f.calls = calls; return f;
}
const CODE = 'implement a function that adds two numbers';
const submit = (body, o) => call(taskHandler, 'POST', { request: CODE, idempotencyKey: key(), ...body }, o);
const act = (body, o) => call(actionHandler, 'POST', body, o);

// Phase 3.4 — session/CSRF audit and lifecycle tests.
import agentPlan from '../api/agent-plan.js';
import { TaskEngine } from '../src/lib/agents/task-engine.js';
const forge = c => { const [p] = c.split('=')[1].split('.'); return `arai_session=${p}.${'0'.repeat(64)}`; }; // valid payload, wrong signature

test('3.4 session: unauthenticated / forged / expired requests can NOT revoke someone else\'s session', async () => {
  const store = fresh(); const victim = newCookie(); const vsid = sidOf(victim);
  for (const c of [undefined, forge(victim), 'arai_session=garbage', 'arai_session=']) { const r = await call(logoutHandler, 'POST', { sid: vsid }, { cookie: c }); assert.equal(r.statusCode, 200); assert.equal(r.data.revocation, 'none', String(c)); }
  const orig = Date.now; // an EXPIRED but correctly signed cookie of the victim is not accepted as proof of identity either
  Date.now = () => orig() + 8 * 86400000; try { const r = await call(logoutHandler, 'POST', {}, { cookie: victim }); assert.equal(r.data.revocation, 'none'); } finally { Date.now = orig; }
  assert.equal(await store.isSessionRevoked(vsid), false); assert.equal(await authenticate({ headers: { cookie: victim } }, store), vsid);
});
test('3.4 session: login with a forged cookie + correct password revokes nothing; sid is fresh (no fixation)', async () => {
  const store = fresh(); const victim = newCookie();
  const r = await call(loginHandler, 'POST', { password: ENV.APP_PASSWORD }, { cookie: forge(victim) });
  assert.equal(r.statusCode, 200); assert.equal(await store.isSessionRevoked(sidOf(victim)), false);
  const mine = cookieOf(r); assert.notEqual(sidOf(mine), sidOf(victim));
  const again = await call(loginHandler, 'POST', { password: ENV.APP_PASSWORD }, {}); assert.notEqual(sidOf(cookieOf(again)), sidOf(mine)); // every login = new sid
  assert.equal(await authenticate({ headers: { cookie: mine } }, store), sidOf(mine), 'a login without a cookie must not revoke an unrelated session');
});
test('3.4 session: every authenticated endpoint rejects missing, forged, expired and revoked sessions', async () => {
  const store = fresh(); const good = newCookie(); const revoked = newCookie(); await call(logoutHandler, 'POST', {}, { cookie: revoked });
  const eps = [[taskHandler, 'GET'], [taskHandler, 'POST', { request: 'research vite', idempotencyKey: 'abcdefgh1' }], [actionHandler, 'POST', { action: 'cancel', taskId: 'task-' + '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12) }], [modelsHandler, 'GET'], [chatHandler, 'POST', { messages: [{ role: 'user', content: 'hi' }] }], [agentPlan, 'POST', { goal: 'g', input: 'i' }]];
  const expired = (() => { const o = Date.now; return async fn => { Date.now = () => o() + 8 * 86400000; try { return await fn(); } finally { Date.now = o; } }; })();
  for (const [h, m, b] of eps) {
    for (const [label, c] of [['none', undefined], ['forged', forge(good)], ['revoked', revoked]]) { const r = await call(h, m, b, { cookie: c }); assert.equal(r.statusCode, 401, `${label} ${m}`); assert.equal(r.data.code, 'session_required'); }
    const r = await expired(() => call(h, m, b, { cookie: good })); assert.equal(r.statusCode, 401, 'expired');
  }
  assert.ok((await call(modelsHandler, 'GET', undefined, { cookie: good })).statusCode !== 401);
});
test('3.4 session: concurrent logout + use — after logout resolves, no request authenticates', async () => {
  fresh(); const c = newCookie();
  await Promise.all([1, 2, 3].map(() => call(logoutHandler, 'POST', {}, { cookie: c })));
  const rs = await Promise.all([1, 2, 3, 4].map(() => call(modelsHandler, 'GET', undefined, { cookie: c }))); assert.ok(rs.every(r => r.statusCode === 401));
});
test('3.4 session: logout response names the real revocation scope (never "global" on memory/file adapters)', async () => {
  fresh(); const r = await call(logoutHandler, 'POST', {}, { cookie: newCookie() }); assert.equal(r.data.revocation, 'process-local');
  const { FileAdapter } = await import('../api/_lib/task-store.js'); const s = new TaskStore(new FileAdapter(mkdtempSync(join(tmpdir(), 'arai-s-')))); setTaskStoreForTests(s);
  assert.equal((await call(logoutHandler, 'POST', {}, { cookie: newCookie() })).data.revocation, 'same-host');
});
test('3.4 session: if the revocation store throws, authentication now FAILS CLOSED (superseded by Phase 3.5; see phase-35.test.js)', async () => {
  const bad = { isSessionRevoked: async () => { throw new Error('store down'); } }; const c = newCookie();
  assert.equal(await authenticate({ headers: { cookie: c } }, bad), null);
});

// ---- CSRF / request validation through the real endpoints ----
const ORIGIN = { host: 'app.example', origin: 'https://app.example', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
test('3.4 csrf: legitimate same-origin app request works end to end', async () => {
  fresh(); const r = await call(modelsHandler, 'GET', undefined, { cookie: newCookie(), headers: ORIGIN }); assert.equal(r.statusCode, 200);
  const t = await call(taskHandler, 'POST', { request: 'research vite release notes', idempotencyKey: key() }, { cookie: newCookie(), headers: ORIGIN, f: provider() }); assert.equal(t.statusCode, 200);
});
test('3.4 csrf: cross-origin / null / invalid origin / cross-site metadata rejected on every state-changing endpoint, before auth or work', async () => {
  fresh(); const f = provider(); const c = newCookie();
  for (const h of [{ host: 'app.example', origin: 'https://evil.example' }, { host: 'app.example', origin: 'null' }, { host: 'app.example', origin: '%%%' }, { host: 'app.example', 'sec-fetch-site': 'cross-site' }, { host: 'app.example', 'sec-fetch-site': 'same-site' }]) {
    for (const [hd, b] of [[taskHandler, { request: 'research vite', idempotencyKey: key() }], [actionHandler, { action: 'cancel', taskId: 'x' }], [logoutHandler, {}], [loginHandler, { password: ENV.APP_PASSWORD }], [chatHandler, { messages: [] }]]) { const r = await call(hd, 'POST', b, { cookie: c, headers: h, f }); assert.equal(r.statusCode, 403, JSON.stringify(h)); }
  }
  assert.equal(f.calls.length, 0);
});
test('3.4 csrf: missing Fetch Metadata and missing Origin is accepted by default (non-browser) and rejected with REQUIRE_ORIGIN=1', async () => {
  fresh(); const c = newCookie();
  assert.equal((await call(modelsHandler, 'GET', undefined, { cookie: c, headers: { host: 'app.example' } })).statusCode, 200);
  const r = await call(logoutHandler, 'POST', {}, { cookie: c, headers: { host: 'app.example', 'content-type': 'application/json' } }); assert.equal(r.statusCode, 200);
  const strict = await withEnv({ REQUIRE_ORIGIN: '1' }, () => call(logoutHandler, 'POST', {}, { cookie: newCookie(), headers: { host: 'app.example' } })); assert.equal(strict.statusCode, 403); assert.equal(strict.data.code, 'missing_origin');
});
test('3.4 csrf: unexpected content types 415, malformed body 400, oversize 413 on real endpoints', async () => {
  fresh(); const c = newCookie();
  for (const ct of ['text/plain', 'application/x-www-form-urlencoded']) assert.equal((await call(taskHandler, 'POST', { request: 'research vite', idempotencyKey: key() }, { cookie: c, headers: { host: 'h', 'content-type': ct } })).statusCode, 415);
  for (const bad of ['not json{', 42, null, [1]]) assert.equal((await call(taskHandler, 'POST', bad, { cookie: c, headers: { host: 'h', 'content-type': 'application/json' } })).statusCode, 400, String(bad));
  assert.equal((await call(taskHandler, 'POST', { request: 'x'.repeat(70000), idempotencyKey: key() }, { cookie: c })).statusCode, 413);
  assert.equal((await call(actionHandler, 'POST', { action: 'cancel', taskId: 'x'.repeat(9000) }, { cookie: c })).statusCode, 413);
});
test('3.4 csrf: cross-origin + expired session → 403 (CSRF decided first); same-origin + expired → 401', async () => {
  fresh(); const c = newCookie(); const o = Date.now; Date.now = () => o() + 8 * 86400000;
  try { assert.equal((await call(actionHandler, 'POST', { action: 'cancel', taskId: 'x' }, { cookie: c, headers: { host: 'a', origin: 'https://b' } })).statusCode, 403); assert.equal((await call(modelsHandler, 'GET', undefined, { cookie: c, headers: ORIGIN })).statusCode, 401); } finally { Date.now = o; }
});

// ---- lifecycle ----
test('3.4 lifecycle: state machine rejects every illegal transition; terminal states are final', () => {
  const NEXT = { created: ['planned', 'cancelled', 'failed', 'requires_user_input'], planned: ['awaiting_approval', 'running', 'cancelled', 'blocked', 'requires_user_input'], awaiting_approval: ['running', 'cancelled', 'blocked'], running: ['verifying', 'awaiting_approval', 'blocked', 'failed', 'cancelled', 'requires_user_input'], verifying: ['completed', 'failed', 'blocked', 'cancelled', 'requires_user_input'], requires_user_input: ['planned', 'cancelled'], blocked: ['cancelled'], completed: [], failed: [], cancelled: [] };
  const e = new TaskEngine();
  for (const from of Object.keys(NEXT)) for (const to of Object.keys(NEXT)) {
    const t = { state: from, history: [] };
    if (NEXT[from].includes(to)) { e.transition(t, to); assert.equal(t.state, to); } else { assert.throws(() => e.transition(t, to), /Illegal transition/, `${from}→${to}`); assert.equal(t.state, from); assert.equal(t.history.length, 0); }
  }
});
test('3.4 lifecycle e2e: awaiting→(approve)→completed; awaiting→(reject)→blocked; awaiting→(cancel)→cancelled; finished tasks cannot be cancelled/approved again', async () => {
  const store = fresh(); const c = newCookie(); const f = provider();
  const mk = async () => { const r = await submit({ workspace: { id: 'proj', files: ['src/a.js'] } }, { cookie: c, f }); return { t: r.data.task, ap: r.data.task.approvalRequests[0] }; };
  const a = await mk(); assert.equal(a.t.state, 'awaiting_approval');
  const ok = await act({ action: 'approve', taskId: a.t.id, approvalId: a.ap.id, token: a.ap.token }, { cookie: c, f }); assert.equal(ok.data.task.state, 'completed'); assert.ok(ok.data.task.toolCalls.some(x => x.toolId === 'workspace.read_file' && x.status === 'ok'));
  const c2 = await act({ action: 'cancel', taskId: a.t.id }, { cookie: c, f }); assert.equal(c2.statusCode, 409); assert.equal(c2.data.code, 'already_finished');
  assert.equal((await act({ action: 'approve', taskId: a.t.id, approvalId: a.ap.id, token: a.ap.token }, { cookie: c, f })).statusCode, 409);
  const b = await mk(); assert.equal((await act({ action: 'reject', taskId: b.t.id, approvalId: b.ap.id }, { cookie: c, f })).data.task.state, 'blocked');
  assert.equal((await act({ action: 'reject', taskId: b.t.id, approvalId: b.ap.id }, { cookie: c, f })).statusCode, 409);
  assert.equal((await act({ action: 'approve', taskId: b.t.id, approvalId: b.ap.id, token: b.ap.token }, { cookie: c, f })).statusCode, 409);
  const d = await mk(); assert.equal((await act({ action: 'cancel', taskId: d.t.id }, { cookie: c, f })).data.task.state, 'cancelled');
  const again = await act({ action: 'cancel', taskId: d.t.id }, { cookie: c, f }); assert.equal(again.data.alreadyCancelled, true);
});
test('3.4 lifecycle: one approval authorises exactly one file read — a second pending approval is independent and still needs its own decision', async () => {
  const store = fresh(); const c = newCookie(); const f = provider();
  const r = await submit({ workspace: { id: 'proj', files: ['src/a.js', 'src/a.js'] } }, { cookie: c, f }); const aps = r.data.task.approvalRequests; assert.ok(aps.length >= 1);
  if (aps.length > 1) { const x = await act({ action: 'approve', taskId: r.data.task.id, approvalId: aps[0].id, token: aps[0].token }, { cookie: c, f }); assert.equal(x.data.task.state, 'awaiting_approval'); assert.equal(x.data.task.approvalRequests.filter(a => a.status === 'pending').length, aps.length - 1); }
});

// ---- adapter conformance suite: any future shared-store adapter must pass these before declaring sharedAcrossInstances:true ----
import { FileAdapter } from '../api/_lib/task-store.js';
const ADAPTERS = { memory: () => new MemoryAdapter(), file: () => new FileAdapter(mkdtempSync(join(tmpdir(), 'arai-conf-'))) };
for (const [name, make] of Object.entries(ADAPTERS)) test(`3.4 conformance[${name}]: get/putIfAbsent/compareAndSet/list contract and concurrency`, async () => {
  const a = make();
  assert.equal(await a.get('k'), null);
  assert.deepEqual(await a.putIfAbsent('k', { v: 1 }), { ok: true, version: 1 }); assert.equal((await a.putIfAbsent('k', { v: 2 })).ok, false);
  assert.deepEqual(await a.get('k'), { value: { v: 1 }, version: 1 });
  assert.equal((await a.compareAndSet('k', 9, { v: 3 })).ok, false); assert.equal((await a.compareAndSet('missing', 1, {})).ok, false);
  assert.deepEqual(await a.compareAndSet('k', 1, { v: 2 }), { ok: true, version: 2 });
  const got = await a.get('k'); got.value.v = 99; assert.equal((await a.get('k')).value.v, 2, 'returned values must be copies');
  await a.putIfAbsent('p:1', { n: 1 }); await a.putIfAbsent('p:2', { n: 2 }); await a.putIfAbsent('q:1', { n: 3 });
  assert.deepEqual((await a.list('p:', 10)).map(r => r.key).sort(), ['p:1', 'p:2']); assert.equal((await a.list('p:', 1)).length, 1);
  const w = await Promise.all(Array.from({ length: 8 }, (_, i) => a.putIfAbsent('race', { i }))); assert.equal(w.filter(r => r.ok).length, 1);
  const v = (await a.get('race')).version; const c = await Promise.all(Array.from({ length: 8 }, (_, i) => a.compareAndSet('race', v, { i }))); assert.equal(c.filter(r => r.ok).length, 1);
  const s = new TaskStore(a); const n = await Promise.all(Array.from({ length: 8 }, () => s.consumeNonce('b'.repeat(32), {}))); assert.equal(n.filter(r => r.consumed).length, 1);
  const cl = await Promise.all(Array.from({ length: 8 }, (_, i) => s.claim('o', 'idem-key-1', `t${i}`))); assert.equal(cl.filter(r => r.claimed).length, 1);
});
test('3.4 storage: capability report never says global for shipped adapters', () => { for (const make of Object.values(ADAPTERS)) { const i = new TaskStore(make()).info; assert.equal(i.globalIdempotency, false); assert.equal(i.globalApprovalConsumption, false); assert.notEqual(i.sessionRevocation, 'global'); } });
