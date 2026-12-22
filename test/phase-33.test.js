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

// ---------------- sessions ----------------
test('session: valid cookie authenticates; tampered, expired and missing do not', async () => {
  const store = fresh(); const c = newCookie();
  assert.equal(await authenticate({ headers: { cookie: c } }, store), sidOf(c));
  assert.equal(await authenticate({ headers: { cookie: c.slice(0, -3) + 'abc' } }, store), null);
  assert.equal(await authenticate({ headers: {} }, store), null);
  const orig = Date.now; Date.now = () => orig() + 8 * 24 * 3600 * 1000; try { assert.equal(await authenticate({ headers: { cookie: c } }, store), null); } finally { Date.now = orig; }
});
test('session: cookie attributes — HttpOnly, SameSite, Path, Max-Age; Secure in production only', () => {
  const dev = cookieHeader('v', 604800, { NODE_ENV: 'development' }); const prod = cookieHeader('v', 604800, { NODE_ENV: 'production' });
  for (const h of [dev, prod]) for (const a of ['HttpOnly', 'Path=/', 'SameSite=Lax', 'Max-Age=604800']) assert.ok(h.includes(a), a);
  assert.ok(!dev.includes('Secure')); assert.ok(prod.includes('; Secure'));
  assert.match(cookieHeader('', 0), /Max-Age=0/);
  const c = newCookie(); const info = getSessionInfo({ headers: { cookie: c } }); assert.equal(info.exp - info.iat, 7 * 86400);
});
test('logout revokes the session id: a copied cookie stops working (same store); response states the reach', async () => {
  const store = fresh(); const c = newCookie();
  assert.equal((await call(modelsHandler, 'GET', undefined, { cookie: c })).statusCode !== 401, true);
  const out = await call(logoutHandler, 'POST', {}, { cookie: c });
  assert.equal(out.statusCode, 200); assert.equal(out.data.revocation, 'process-local'); assert.match(out.headers['Set-Cookie'], /Max-Age=0/);
  for (const [h, m, b] of [[taskHandler, 'GET'], [modelsHandler, 'GET'], [chatHandler, 'POST', { messages: [{ role: 'user', content: 'hi' }] }]]) { const r = await call(h, m, b, { cookie: c }); assert.equal(r.statusCode, 401, h.name); assert.equal(r.data.code, 'session_required'); }
  assert.equal((await call(statusHandler, 'GET', undefined, { cookie: c })).data.authenticated, false);
  assert.equal(await store.isSessionRevoked(sidOf(c)), true);
});
test('logout of one session does not affect another session (isolation)', async () => {
  fresh(); const a = newCookie(), b = newCookie();
  await call(logoutHandler, 'POST', {}, { cookie: a });
  assert.equal((await call(statusHandler, 'GET', undefined, { cookie: b })).data.authenticated, true);
});
test('login rotates: a new sid is issued and the presented old session is revoked', async () => {
  fresh(); const old = newCookie();
  const r = await call(loginHandler, 'POST', { password: ENV.APP_PASSWORD }, { cookie: old });
  assert.equal(r.statusCode, 200); const fresh1 = cookieOf(r); assert.notEqual(sidOf(fresh1), sidOf(old));
  assert.equal((await call(statusHandler, 'GET', undefined, { cookie: old })).data.authenticated, false);
  assert.equal((await call(statusHandler, 'GET', undefined, { cookie: fresh1 })).data.authenticated, true);
  const bad = await call(loginHandler, 'POST', { password: 'wrong' }, { cookie: fresh1 }); assert.equal(bad.statusCode, 401);
  assert.equal((await call(statusHandler, 'GET', undefined, { cookie: fresh1 })).data.authenticated, true, 'failed login must not revoke the existing session');
});
test('revocation is reported as process-local for MemoryAdapter and never claimed global', async () => {
  const s = fresh(); assert.equal(s.info.sessionRevocation, 'process-local'); assert.equal(s.info.globalApprovalConsumption, false);
});
test('cross-session isolation: tasks and approvals are bound to the session that created them', async () => {
  fresh(); const A = newCookie(), B = newCookie(); const f = provider();
  const r = await submit({ workspace: { id: 'proj', files: ['src/a.js'] } }, { cookie: A, f }); const t = r.data.task; const ap = t.approvalRequests[0];
  assert.equal((await call(taskHandler, 'GET', undefined, { cookie: B, query: { id: t.id } })).statusCode, 404);
  assert.equal((await call(taskHandler, 'GET', undefined, { cookie: B })).data.tasks.length, 0);
  assert.equal((await act({ action: 'approve', taskId: t.id, approvalId: ap.id, token: ap.token }, { cookie: B, f })).statusCode, 404);
  assert.equal((await act({ action: 'cancel', taskId: t.id }, { cookie: B, f })).statusCode, 404);
  assert.equal(f.calls.length, 0);
});
test('a revoked session can no longer approve a pending approval', async () => {
  fresh(); const c = newCookie(); const f = provider(); const r = await submit({ workspace: { id: 'proj', files: ['src/a.js'] } }, { cookie: c, f }); const t = r.data.task; const ap = t.approvalRequests[0];
  await call(logoutHandler, 'POST', {}, { cookie: c });
  const a = await act({ action: 'approve', taskId: t.id, approvalId: ap.id, token: ap.token }, { cookie: c, f }); assert.equal(a.statusCode, 401); assert.equal(f.calls.length, 0);
});

// ---------------- CSRF / request validation ----------------
const V = (headers, { method = 'POST', body = {}, max = 1024, env = {} } = {}) => { const res = mkres(); const ok = validateRequest({ method, headers, body }, res, max, env); return { ok, status: res.statusCode, data: res.data }; };
test('CSRF policy: same-origin accepted', () => { assert.equal(V({ host: 'app.example', origin: 'https://app.example', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }).ok, true); });
test('CSRF policy: mismatched origin rejected (403)', () => { assert.equal(V({ host: 'app.example', origin: 'https://evil.example' }).status, 403); });
test('CSRF policy: invalid / null origin rejected (403)', () => { for (const o of ['null', 'not a url', 'javascript:alert(1)']) assert.equal(V({ host: 'app.example', origin: o }).status, 403, o); });
test('CSRF policy: Sec-Fetch-Site cross-site/same-site rejected even when Origin is missing', () => { for (const s of ['cross-site', 'same-site']) { const r = V({ host: 'app.example', 'sec-fetch-site': s }); assert.equal(r.status, 403); assert.equal(r.data.code, 'cross_site'); } });
test('CSRF policy: missing Origin — accepted for non-browser clients by default, rejected when REQUIRE_ORIGIN=1', () => {
  assert.equal(V({ host: 'app.example', 'content-type': 'application/json' }).ok, true);
  const r = V({ host: 'app.example', 'content-type': 'application/json' }, { env: { REQUIRE_ORIGIN: '1' } }); assert.equal(r.status, 403); assert.equal(r.data.code, 'missing_origin');
  assert.equal(V({ host: 'app.example' }, { method: 'GET', env: { REQUIRE_ORIGIN: '1' } }).ok, true, 'safe methods unaffected');
});
test('request validation: non-JSON content type rejected (415); JSON with charset accepted', () => {
  for (const ct of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) assert.equal(V({ host: 'h', 'content-type': ct }).status, 415, ct);
  assert.equal(V({ host: 'h', 'content-type': 'application/json; charset=utf-8' }).ok, true);
});
test('request validation: oversized body rejected (413)', () => { assert.equal(V({ host: 'h' }, { body: { x: 'a'.repeat(2000) }, max: 1024 }).status, 413); });
test('CSRF applies to the real endpoints: a cross-site approval is refused before any work', async () => {
  fresh(); const c = newCookie(); const f = provider();
  const r = await act({ action: 'cancel', taskId: 'task-' + '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12) }, { cookie: c, f, headers: { host: 'app.example', origin: 'https://evil.example' } });
  assert.equal(r.statusCode, 403); assert.equal(f.calls.length, 0);
});

// ---------------- manual routing ----------------
const modelOf = f => f.calls.map(b => b.model);
test('routing: auto routing still works and records mode=auto', async () => {
  fresh(); const f = provider(); const r = await submit({ request: 'research vite release notes' }, { cookie: newCookie(), f });
  assert.equal(r.statusCode, 200); assert.equal(r.data.task.routing.mode, 'auto'); assert.ok(f.calls.length >= 1);
});
test('routing: manual uses EXACTLY the requested provider/model for every call', async () => {
  fresh(); const f = provider(); const providers = (await call(modelsHandler, 'GET', undefined, { cookie: newCookie(), f })).data.providers; assert.ok(providers.length);
  const p = providers[0]; const r = await submit({ request: 'research vite release notes', mode: 'manual', providerId: p.id, model: 'other' }, { cookie: newCookie(), f });
  assert.equal(r.statusCode, 200, JSON.stringify(r.data)); assert.deepEqual(r.data.task.routing, { mode: 'manual', providerId: p.id, model: 'other' });
  assert.ok(f.calls.length >= 1); assert.ok(modelOf(f).every(m => m === 'other'), modelOf(f).join());
});
test('routing: invalid provider → 400 provider_unavailable, nothing sent', async () => {
  fresh(); const f = provider(); const r = await submit({ request: 'research vite release notes', mode: 'manual', providerId: 'nope', model: 'demo-model' }, { cookie: newCookie(), f });
  assert.equal(r.statusCode, 400); assert.equal(r.data.code, 'provider_unavailable'); assert.equal(f.calls.length, 0);
});
test('routing: unknown model → 400 model_unavailable, nothing sent, NO substitution', async () => {
  fresh(); const f = provider(); const c = newCookie(); const pid = (await call(modelsHandler, 'GET', undefined, { cookie: c, f })).data.providers[0].id;
  const r = await submit({ request: 'research vite release notes', mode: 'manual', providerId: pid, model: 'ghost-model' }, { cookie: c, f });
  assert.equal(r.statusCode, 400); assert.equal(r.data.code, 'model_unavailable'); assert.equal(r.data.retryable, false); assert.equal(f.calls.length, 0);
});
test('routing: manual model failing upstream is NOT retried on another model', async () => {
  fresh(); const f = provider(() => new Response('{}', { status: 500 })); const c = newCookie(); const pid = (await call(modelsHandler, 'GET', undefined, { cookie: c, f })).data.providers[0].id;
  const r = await submit({ request: 'research vite release notes', mode: 'manual', providerId: pid, model: 'demo-model' }, { cookie: c, f });
  assert.equal(r.data.task.state, 'failed'); assert.ok(r.data.task.results.every(x => x.status !== 'ok')); assert.ok(f.calls.length >= 1); assert.ok(modelOf(f).every(m => m === 'demo-model')); assert.ok(!modelOf(f).includes('other'));
});
test('routing: manual validation rejects missing provider/model; chat route unchanged', async () => {
  fresh(); const f = provider(); const c = newCookie();
  assert.equal((await submit({ mode: 'manual' }, { cookie: c, f })).statusCode, 400);
  const chat = await call(chatHandler, 'POST', { messages: [{ role: 'user', content: 'hello there' }] }, { cookie: c, f: provider(() => okRes('hi')) }); assert.equal(chat.statusCode, 200); assert.equal(chat.data.routing, 'auto');
});
test('client: routingSelection never invents or defaults a provider/model', () => {
  const P = [{ id: 'a', name: 'A', models: ['m1', 'm2'] }];
  assert.deepEqual(routingSelection({ mode: 'auto' }, P).fields, { mode: 'auto' });
  assert.equal(routingSelection({ mode: 'manual' }, P).ok, false);
  assert.equal(routingSelection({ mode: 'manual', providerId: 'zzz', model: 'm1' }, P).ok, false);
  assert.equal(routingSelection({ mode: 'manual', providerId: 'a', model: 'm9' }, P).ok, false);
  const ok = routingSelection({ mode: 'manual', providerId: 'a', model: 'm2' }, P); assert.deepEqual(ok.fields, { mode: 'manual', providerId: 'a', model: 'm2' }); assert.match(ok.label, /A · m2 \(manual — no substitution\)/);
  assert.equal(routingSelection({ mode: 'x' }, P).ok, false);
});
test('client: selection is retained across refresh while still listed, cleared (not swapped) when it disappears', () => {
  const P = [{ id: 'a', models: ['m1'] }, { id: 'b', models: ['x'] }];
  assert.deepEqual(reconcileSelection({ providerId: 'a', model: 'm1' }, P), { providerId: 'a', model: 'm1', notice: '' });
  const gone = reconcileSelection({ providerId: 'a', model: 'zz' }, P); assert.equal(gone.model, ''); assert.match(gone.notice, /no longer listed/);
  const noProv = reconcileSelection({ providerId: 'c', model: 'q' }, P); assert.equal(noProv.model, ''); assert.match(noProv.notice, /no longer available/);
});
test('client: fetchModelCatalogue maps /api/models and surfaces errors', async () => {
  const ok = await fetchModelCatalogue(async () => new Response(JSON.stringify({ providers: [{ id: 'a', name: 'A', models: ['m'], verified: true }, { bad: 1 }] }), { status: 200 })); assert.deepEqual(ok, [{ id: 'a', name: 'A', models: ['m'], verified: true }]);
  await assert.rejects(fetchModelCatalogue(async () => new Response(JSON.stringify({ error: 'x', code: 'session_required' }), { status: 401 })), /sign in again/);
});

// ---------------- approval expiry / state consistency ----------------
const sidStore = (store, c) => [store, sidOf(c)];
async function pending(store, c, f) { const r = await submit({ workspace: { id: 'proj', files: ['src/a.js'] } }, { cookie: c, f }); return { t: r.data.task, ap: r.data.task.approvalRequests[0] }; }
const expireNow = (store, sid, id) => store.mutateTask(sid, id, t => { for (const a of t.approvals) a.expiresAt = Date.now() - 1000; });
test('approval expiry: reload (GET) expires the approval, blocks the task, and the card is no longer actionable', async () => {
  const store = fresh(); const c = newCookie(); const f = provider(); const { t, ap } = await pending(store, c, f);
  await expireNow(store, sidOf(c), t.id);
  const g = await call(taskHandler, 'GET', undefined, { cookie: c, query: { id: t.id } });
  assert.equal(g.data.task.state, 'blocked'); assert.match(g.data.task.finalOutput.message, /expired/i);
  assert.equal(g.data.task.approvalRequests[0].status, 'expired'); assert.equal(g.data.task.approvalRequests[0].executable, false); assert.ok(!g.data.task.approvalRequests[0].token);
  const list = await call(taskHandler, 'GET', undefined, { cookie: c }); assert.equal(list.data.tasks[0].state, 'blocked');
  assert.equal(f.calls.length, 0);
});
test('approval expiry: approving an expired approval is refused (410), runs nothing, and leaves a consistent blocked task', async () => {
  const store = fresh(); const c = newCookie(); const f = provider(); const { t, ap } = await pending(store, c, f);
  await expireNow(store, sidOf(c), t.id);
  const a = await act({ action: 'approve', taskId: t.id, approvalId: ap.id, token: ap.token }, { cookie: c, f });
  assert.equal(a.statusCode, 410); assert.equal(a.data.code, 'expired'); assert.equal(f.calls.length, 0);
  const g = await call(taskHandler, 'GET', undefined, { cookie: c, query: { id: t.id } }); assert.equal(g.data.task.state, 'blocked'); assert.ok(!g.data.task.toolCalls.some(x => x.toolId === "workspace.read_file" && x.status !== "rejected"), "read_file must not have run");
  const again = await act({ action: 'approve', taskId: t.id, approvalId: ap.id, token: ap.token }, { cookie: c, f }); assert.equal(again.statusCode, 409);
});
test('approval: reject then approve is refused; cancel then approve is refused; none execute', async () => {
  const store = fresh(); const c = newCookie(); const f = provider();
  const a1 = await pending(store, c, f); const rej = await act({ action: 'reject', taskId: a1.t.id, approvalId: a1.ap.id }, { cookie: c, f }); assert.equal(rej.statusCode, 200); assert.equal(rej.data.task.state, 'blocked');
  assert.equal((await act({ action: 'approve', taskId: a1.t.id, approvalId: a1.ap.id, token: a1.ap.token }, { cookie: c, f })).statusCode, 409);
  const a2 = await pending(store, c, f); assert.equal((await act({ action: 'cancel', taskId: a2.t.id }, { cookie: c, f })).data.task.state, 'cancelled');
  const x = await act({ action: 'approve', taskId: a2.t.id, approvalId: a2.ap.id, token: a2.ap.token }, { cookie: c, f }); assert.equal(x.statusCode, 409); assert.equal(x.data.code, 'task_cancelled'); assert.equal(f.calls.length, 0);
});
test('approval: reload before expiry re-issues a token for the same approval; after approval the card is gone', async () => {
  const store = fresh(); const c = newCookie(); const f = provider(); const { t, ap } = await pending(store, c, f);
  const g = await call(taskHandler, 'GET', undefined, { cookie: c, query: { id: t.id } }); const ap2 = g.data.task.approvalRequests[0];
  assert.equal(ap2.id, ap.id); assert.equal(ap2.expiresAt, ap.expiresAt); assert.ok(ap2.token);
  const a = await act({ action: 'approve', taskId: t.id, approvalId: ap.id, token: ap2.token }, { cookie: c, f }); assert.equal(a.statusCode, 200);
  const g2 = await call(taskHandler, 'GET', undefined, { cookie: c, query: { id: t.id } }); assert.ok(g2.data.task.approvalRequests.every(x => !x.token && x.status !== 'pending'));
});
test('approval: an approval for another tool/task/args cannot be used on this task (binding)', async () => {
  const store = fresh(); const c = newCookie(); const f = provider(); const a = await pending(store, c, f); const b = await pending(store, c, f);
  const r = await act({ action: 'approve', taskId: a.t.id, approvalId: a.ap.id, token: b.ap.token }, { cookie: c, f }); assert.equal(r.statusCode, 403); assert.equal(f.calls.length, 0);
  const r2 = await act({ action: 'approve', taskId: a.t.id, approvalId: b.ap.id, token: b.ap.token }, { cookie: c, f }); assert.equal(r2.statusCode, 404);
});
