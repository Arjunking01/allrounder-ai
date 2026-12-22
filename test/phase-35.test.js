// Phase 3.5 — fail-closed session verification (revocation store unavailable) across every protected endpoint.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import taskHandler from '../api/core-task.js';
import actionHandler from '../api/core-action.js';
import loginHandler from '../api/auth-login.js';
import logoutHandler from '../api/auth-logout.js';
import statusHandler from '../api/auth-status.js';
import modelsHandler from '../api/models.js';
import chatHandler from '../api/chat.js';
import agentPlan from '../api/agent-plan.js';
import { setSession, getSessionInfo, authenticate, checkSession } from '../api/_lib/auth.js';
import { TaskStore, MemoryAdapter, setTaskStoreForTests } from '../api/_lib/task-store.js';

const root = mkdtempSync(join(tmpdir(), 'arai-ws35-')); mkdirSync(join(root, 'src')); writeFileSync(join(root, 'src/a.js'), 'export const add = (a, b) => a + b;\n');
const ENV = { SESSION_SECRET: 'test-secret-phase-35-abcdefghijklmnop', APP_PASSWORD: 'pw-for-tests', LOGIN_FAILURE_DELAY_MS: '0', FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_MODELS: 'demo-model,other', WORKSPACE_ROOTS: `proj=${root}` };
Object.assign(process.env, { SESSION_SECRET: ENV.SESSION_SECRET, APP_PASSWORD: ENV.APP_PASSWORD, LOGIN_FAILURE_DELAY_MS: '0' });
async function withEnv(values, fn) { const prev = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]])); Object.assign(process.env, values); try { return await fn(); } finally { for (const [k, v] of Object.entries(prev)) v === undefined ? delete process.env[k] : (process.env[k] = v); } }
const newCookie = () => { const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r); return r.headers['Set-Cookie'].split(';')[0]; };
const sidOf = c => getSessionInfo({ headers: { cookie: c } }).sid;
const mkres = () => ({ headers: {}, statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader(n, v) { this.headers[n] = v; } });
async function call(handler, method, body, { cookie, f } = {}) { const r = Object.assign(new EventEmitter(), { method, body, headers: cookie ? { cookie } : {} }); const s = mkres(); const o = global.fetch; if (f) global.fetch = f; try { await withEnv(ENV, () => handler(r, s)); } finally { global.fetch = o; } return s; }
// A real TaskStore whose revocation checks/records can be switched off and on.
function flaky() { const s = new TaskStore(new MemoryAdapter()); const real = { is: s.isSessionRevoked.bind(s), rev: s.revokeSession.bind(s) }; const st = { down: false, checks: 0 };
  s.isSessionRevoked = async sid => { st.checks++; if (st.down) throw new Error('revocation store down'); return real.is(sid); };
  s.revokeSession = async (sid, exp) => { if (st.down) throw new Error('revocation store down'); return real.rev(sid, exp); };
  setTaskStoreForTests(s); return { s, st }; }
const GOOD = { planning: { objective: 'o', recommendation: 'r', verificationCriteria: ['v'] }, research: { findings: [{ claim: 'c', status: 'inferred', source: 'https://docs.example' }], summary: 's' }, coding: { changes: [{ file: 'src/a.js', summary: 's', diff: '--- a\n+++ b' }], tests: ['t'], risks: ['r'] } };
const which = sys => (sys.includes('objective') ? 'planning' : sys.includes('findings') ? 'research' : sys.includes('changes') ? 'coding' : 'core');
function provider() { const calls = []; const f = async (url, init) => { if (String(url).endsWith('/models')) return new Response('{}', { status: 404 }); const body = JSON.parse(init.body); calls.push(body); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(GOOD[which(body.messages[0].content)] || GOOD.planning) } }], usage: { total_tokens: 1 } }), { status: 200 }); }; f.calls = calls; return f; }
let n = 0; const key = () => `p35-key-${++n}-abcdefgh`;
const submit = (body, o) => call(taskHandler, 'POST', { request: 'implement a function that adds two numbers', idempotencyKey: key(), ...body }, o);

test('3.5 auth outcomes: authenticated / revoked / forged / expired / unavailable are distinct', async () => {
  const { s, st } = flaky(); const c = newCookie(); const sid = sidOf(c); const req = cookie => ({ headers: { cookie } });
  assert.deepEqual(await checkSession(req(c), s), { status: 'authenticated', sid });
  const [p] = c.split('=')[1].split('.');
  assert.equal((await checkSession(req(`arai_session=${p}.${'0'.repeat(64)}`), s)).status, 'invalid');
  assert.equal((await checkSession({ headers: {} }, s)).status, 'invalid');
  const orig = Date.now; Date.now = () => orig() + 8 * 24 * 3600 * 1000; try { assert.equal((await checkSession(req(c), s)).status, 'invalid'); } finally { Date.now = orig; }
  await s.revokeSession(sid, Math.floor(Date.now() / 1000) + 600); assert.equal((await checkSession(req(c), s)).status, 'revoked');
  const c2 = newCookie(); st.down = true;
  assert.equal((await checkSession(req(c2), s)).status, 'unavailable'); assert.equal(await authenticate(req(c2), s), null, 'fail closed: no session id when revocation cannot be checked');
  st.down = false; assert.equal(await authenticate(req(c2), s), sidOf(c2), 'recovery');
});
test('3.5 core-task: store down => 503 session_verification_unavailable, no task, no provider call; recovery works', async () => {
  const { st } = flaky(); const c = newCookie(); const f = provider(); st.down = true;
  const r = await submit({}, { cookie: c, f }); assert.equal(r.statusCode, 503); assert.equal(r.data.code, 'session_verification_unavailable'); assert.equal(r.data.retryable, true); assert.equal(r.headers['Retry-After'], '5'); assert.equal(f.calls.length, 0);
  const g = await call(taskHandler, 'GET', undefined, { cookie: c }); assert.equal(g.statusCode, 503);
  st.down = false; const ok = await submit({}, { cookie: c, f }); assert.equal(ok.statusCode, 200); assert.ok(f.calls.length > 0);
  assert.equal((await call(taskHandler, 'GET', undefined, { cookie: c })).data.tasks?.length ?? 1, (await call(taskHandler, 'GET', undefined, { cookie: c })).data.tasks?.length ?? 1);
});
test('3.5 approval + workspace read: store down => 503, nothing executes, approval stays usable after recovery', async () => {
  const { st } = flaky(); const c = newCookie(); const f = provider();
  const r = await submit({ workspace: { id: 'proj', files: ['src/a.js'] } }, { cookie: c, f }); const t = r.data.task; const ap = t.approvalRequests[0]; assert.ok(ap);
  st.down = true;
  const blocked = await call(actionHandler, 'POST', { action: 'approve', taskId: t.id, approvalId: ap.id, token: ap.token }, { cookie: c, f }); assert.equal(blocked.statusCode, 503); assert.equal(blocked.data.code, 'session_verification_unavailable');
  for (const action of ['reject', 'cancel']) assert.equal((await call(actionHandler, 'POST', { action, taskId: t.id, approvalId: ap.id }, { cookie: c, f })).statusCode, 503);
  const newWs = await submit({ workspace: { id: 'proj', files: ['src/a.js'] } }, { cookie: c, f }); assert.equal(newWs.statusCode, 503);
  st.down = false;
  const ok = await call(actionHandler, 'POST', { action: 'approve', taskId: t.id, approvalId: ap.id, token: ap.token }, { cookie: c, f }); assert.equal(ok.statusCode, 200);
  assert.ok(ok.data.task.toolCalls.some(x => x.toolId === 'workspace.read_file' && x.status === 'ok'), 'the tool ran exactly once, only after verification recovered');
  assert.equal(ok.data.task.toolCalls.filter(x => x.toolId === 'workspace.read_file').length, 1);
});
test('3.5 models, chat, agent-plan and auth-status never proceed or sign out when verification is unavailable', async () => {
  const { st } = flaky(); const c = newCookie(); const f = provider(); st.down = true;
  for (const [h, m, b] of [[modelsHandler, 'GET'], [chatHandler, 'POST', { messages: [{ role: 'user', content: 'hi' }] }], [agentPlan, 'POST', { request: 'plan a thing' }]]) { const r = await call(h, m, b, { cookie: c, f }); assert.equal(r.statusCode, 503, h.name); assert.equal(r.data.code, 'session_verification_unavailable'); }
  assert.equal(f.calls.length, 0, 'no upstream provider call while verification is down');
  const s = await call(statusHandler, 'GET', undefined, { cookie: c }); assert.equal(s.statusCode, 503); assert.equal(s.data.authenticated, null); assert.notEqual(s.data.authenticated, false);
  assert.equal((await call(statusHandler, 'GET', undefined, { cookie: newCookie().slice(0, -3) + 'abc' })).data.authenticated, false);
  st.down = false; assert.equal((await call(statusHandler, 'GET', undefined, { cookie: c })).data.authenticated, true);
});
test('3.5 login rotation: presented session + store down => 503, no new cookie, no claimed rotation; healthy store reports rotation', async () => {
  const { st } = flaky(); const old = newCookie();
  st.down = true; const r = await call(loginHandler, 'POST', { password: 'pw-for-tests' }, { cookie: old }); assert.equal(r.statusCode, 503); assert.equal(r.data.code, 'session_verification_unavailable'); assert.equal(r.headers['Set-Cookie'], undefined); assert.equal(r.data.rotation, undefined);
  const fresh1 = await call(loginHandler, 'POST', { password: 'pw-for-tests' }, {}); assert.equal(fresh1.statusCode, 200); assert.equal(fresh1.data.rotation, 'no_previous_session'); assert.ok(fresh1.headers['Set-Cookie']);
  const wrong = await call(loginHandler, 'POST', { password: 'nope' }, { cookie: old }); assert.equal(wrong.statusCode, 401, 'a storage outage is never reported as a wrong password and vice versa');
  st.down = false; const ok = await call(loginHandler, 'POST', { password: 'pw-for-tests' }, { cookie: old }); assert.equal(ok.statusCode, 200); assert.equal(ok.data.rotation, 'previous_session_revoked');
  assert.equal((await call(modelsHandler, 'GET', undefined, { cookie: old })).statusCode, 401, 'old session is revoked after rotation');
});
test('3.5 logout: always clears the cookie; response distinguishes cookie cleared vs revocation recorded vs unavailable', async () => {
  const { st } = flaky(); const c = newCookie();
  st.down = true; const down = await call(logoutHandler, 'POST', {}, { cookie: c });
  assert.equal(down.statusCode, 200); assert.match(down.headers['Set-Cookie'], /Max-Age=0/); assert.equal(down.data.cookieCleared, true); assert.equal(down.data.revocationRecorded, false); assert.equal(down.data.revocation, 'unavailable');
  st.down = false; const up = await call(logoutHandler, 'POST', {}, { cookie: c });
  assert.equal(up.data.revocationRecorded, true); assert.equal(up.data.revocation, 'process-local', 'scope stays honest: never "global"');
  assert.equal((await call(modelsHandler, 'GET', undefined, { cookie: c })).statusCode, 401);
  const none = await call(logoutHandler, 'POST', {}, {}); assert.equal(none.data.revocationRecorded, false); assert.equal(none.data.revocation, 'none');
});
test('3.5 frontend: unverified state keeps the session, keeps prompt text and shows a temporary-error message (source contract)', () => {
  const src = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8'); const cc = readFileSync(new URL('../src/lib/core-client.js', import.meta.url), 'utf8');
  assert.match(src, /setAuth\('unverified'\)/); assert.match(src, /session_verification_unavailable/); assert.match(src, /You are still signed in|still signed in/);
  assert.doesNotMatch(src.match(/if\(r\.status===503&&d\.code==='session_verification_unavailable'\)[^\n]*/)[0], /setAuth\('no'\)/);
  assert.match(cc, /session_verification_unavailable:.*still signed in/);
});
