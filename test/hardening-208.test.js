import test from 'node:test';
import assert from 'node:assert/strict';
import chat from '../api/chat.js';
import login from '../api/auth-login.js';
import { setSession } from '../api/_lib/auth.js';
import { buildProviderAttempts } from '../api/_lib/gateway.js';

const BASE = { SESSION_SECRET: 'phase-208-session-secret-0123456789', FREELLMAPI_BASE_URL: 'https://a.example/v1', FREELLMAPI_API_KEY: 'sk-a', FREELLMAPI_MODELS: 'a1,a2,a3,a4,a5,a6', OMNIROUTE_BASE_URL: 'https://b.example/v1', OMNIROUTE_API_KEY: 'sk-b', OMNIROUTE_MODELS: 'b1,b2', CUSTOM_GATEWAY_BASE_URL: 'https://c.example/v1', CUSTOM_GATEWAY_API_KEY: 'sk-c', CUSTOM_GATEWAY_MODELS: 'c1', ENABLE_VERCEL_AI_GATEWAY: undefined, AI_GATEWAY_API_KEY: undefined, LOGIN_FAILURE_DELAY_MS: '0', APP_PASSWORD: 'correct horse battery staple' };
async function withEnv(values, fn) {
  const prev = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(values)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
function req(body, method = 'POST') { const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r); return { method, body, headers: { cookie: r.headers['Set-Cookie'].split(';')[0] } }; }
function resp() { return { headers: {}, statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader(n, v) { this.headers[n] = v; } }; }
async function withFetch(fn, body) { const o = global.fetch; global.fetch = fn; try { return await body(); } finally { global.fetch = o; } }
const ok = c => new Response(JSON.stringify({ choices: [{ message: { content: c } }] }), { status: 200 });
const catalogue = ids => new Response(JSON.stringify({ data: ids.map(id => ({ id })) }), { status: 200 });
// router(modelsFor, infer): live catalogues per host; infer(host, model) -> Response | throws
function router(infer, live = { 'a.example': ['a1','a2','a3','a4','a5','a6'], 'b.example': ['b1','b2'], 'c.example': ['c1'] }) {
  const calls = [];
  const f = async (url, opts = {}) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/models')) { const l = live[u.host]; return l === null ? new Response('', { status: 404 }) : catalogue(l ?? []); }
    const model = JSON.parse(opts.body).model; calls.push(`${u.host}:${model}`);
    return infer(u.host, model, calls.length);
  };
  f.calls = calls; return f;
}
const M = [{ role: 'user', content: 'hi' }];
const run = async (f, body = { messages: M }, env = BASE) => withEnv(env, () => withFetch(f, async () => { const res = resp(); await chat(req(body), res); return res; }));

// ---- Four-attempt policy -------------------------------------------------
test('limit applies to upstream inference calls per request: 6 live models on one provider -> 4 calls', async () => {
  const f = router(() => new Response('', { status: 500 }));
  const res = await run(f, { messages: M }, { ...BASE, OMNIROUTE_BASE_URL: undefined, CUSTOM_GATEWAY_BASE_URL: undefined });
  assert.equal(res.statusCode, 502); assert.deepEqual(f.calls, ['a.example:a1', 'a.example:a2', 'a.example:a3', 'a.example:a4']);
});
test('three providers: interleaved, never the same candidate twice, healthy verified model reached on attempt 2', async () => {
  const f = router((host) => host === 'b.example' ? ok('b answered') : new Response('', { status: 500 }));
  const res = await run(f);
  assert.equal(res.statusCode, 200); assert.equal(res.data.providerId, 'omniroute'); assert.equal(res.data.model, 'b1');
  assert.deepEqual(f.calls, ['a.example:a1', 'b.example:b1']);
});
test('four providers with one model each use exactly four calls', async () => {
  const f = router(() => new Response('', { status: 503 }), { 'a.example': ['a1'], 'b.example': ['b1'], 'c.example': ['c1'], 'g.example': ['g1'] });
  const res = await run(f, { messages: M }, { ...BASE, ENABLE_VERCEL_AI_GATEWAY: 'true', AI_GATEWAY_BASE_URL: 'https://g.example/v1', AI_GATEWAY_API_KEY: 'sk-g', AI_GATEWAY_MODELS: 'g1', FREELLMAPI_MODELS: 'a1', OMNIROUTE_MODELS: 'b1' });
  assert.equal(f.calls.length, 4); assert.equal(new Set(f.calls).size, 4); assert.equal(res.data.attempts.length, 4);
});
test('verified candidates precede unverified ones even when the unverified provider has higher priority', async () => {
  const f = router(() => new Response('', { status: 500 }), { 'a.example': null, 'b.example': ['b1', 'b2'], 'c.example': ['c1'] });
  await run(f);
  assert.deepEqual(f.calls.slice(0, 3), ['b.example:b1', 'c.example:c1', 'b.example:b2']);
  assert.ok(f.calls[3].startsWith('a.example:'));
});
test('provider-wide 401 is excluded and its skipped slots do not consume attempts', async () => {
  const f = router((host) => host === 'a.example' ? new Response('', { status: 401 }) : new Response('', { status: 500 }));
  const res = await run(f);
  assert.equal(f.calls.filter(c => c.startsWith('a.example')).length, 1);
  assert.equal(f.calls.length, 4);
  assert.equal(res.statusCode, 502);
});
test('provider-wide 402 is excluded the same way (no paid/billing retries)', async () => {
  const f = router((host) => host === 'a.example' ? new Response('', { status: 402 }) : new Response('', { status: 500 }));
  await run(f);
  assert.equal(f.calls.filter(c => c.startsWith('a.example')).length, 1);
});
test('model-specific 403 does not exclude the provider', async () => {
  const f = router((host, model) => model === 'a1' ? new Response('', { status: 403 }) : ok('ok'), { 'a.example': ['a1', 'a2'] });
  const res = await run(f, { messages: M }, { ...BASE, OMNIROUTE_BASE_URL: undefined, CUSTOM_GATEWAY_BASE_URL: undefined });
  assert.equal(res.data.model, 'a2'); assert.equal(res.data.fallbackCount, 1);
});
test('repeated 429 on one provider stays bounded', async () => {
  const f = router(() => new Response('', { status: 429 }));
  const res = await run(f);
  assert.equal(f.calls.length, 4); assert.ok(res.data.attempts.every(a => a.kind === 'http_429'));
});
test('timeout then empty response then success; actual responder is reported', async () => {
  const f = router((h, m, n) => { if (n === 1) throw Object.assign(new Error('t'), { name: 'TimeoutError' }); if (n === 2) return ok(''); return ok('third'); });
  const res = await run(f);
  assert.equal(res.statusCode, 200); assert.equal(res.data.content, 'third'); assert.equal(res.data.fallbackCount, 2);
  assert.equal(`${new URL(res.data.providerId === 'freellmapi' ? 'https://a.example' : res.data.providerId === 'omniroute' ? 'https://b.example' : 'https://c.example').host}:${res.data.model}`, f.calls[2]);
});
test('buildProviderAttempts never returns duplicates across providers sharing model names', () => {
  const a = { id: 'a' }, b = { id: 'b' };
  const att = buildProviderAttempts([{ provider: a, models: ['m', 'm'], verified: true }, { provider: b, models: ['m'], verified: true }], 10);
  assert.deepEqual(att.map(x => `${x.provider.id}:${x.model}`), ['a:m', 'b:m']);
});

// ---- Upstream 401 vs session 401 -----------------------------------------
test('upstream provider 401 is never returned as an app 401; session 401 carries a distinct code', async () => {
  const f = router(() => new Response('', { status: 401 }));
  const res = await run(f);
  assert.equal(res.statusCode, 502); assert.equal(res.data.code, 'all_attempts_failed');
  assert.ok(res.data.attempts.some(a => a.kind === 'http_401'));
  await withEnv(BASE, async () => { const r = resp(); await chat({ method: 'POST', body: { messages: M }, headers: {} }, r); assert.equal(r.statusCode, 401); assert.equal(r.data.code, 'session_required'); });
});

// ---- Manual mode: every error category -----------------------------------
const MANUAL = { messages: M, mode: 'manual', providerId: 'freellmapi', model: 'a2' };
const manualCases = {
  http_401: () => new Response('', { status: 401 }), http_402: () => new Response('', { status: 402 }), http_403: () => new Response('', { status: 403 }),
  http_429: () => new Response('', { status: 429 }), http_500: () => new Response('', { status: 500 }),
  timeout: () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }, network: () => { throw new TypeError('down'); },
  invalid_json: () => new Response('{{', { status: 200 }), empty_response: () => ok(' '), response_too_large: () => ok('x'.repeat(120001))
};
for (const [kind, infer] of Object.entries(manualCases)) {
  test(`manual ${kind}: exactly one call to the chosen provider/model, no substitution, retryable error`, async () => {
    const f = router(infer);
    const res = await run(f, MANUAL);
    assert.equal(res.statusCode, 502); assert.deepEqual(f.calls, ['a.example:a2']);
    assert.equal(res.data.attempts[0].kind, kind); assert.equal(res.data.retryable, true);
  });
}
test('manual selection is never overridden even if another provider is verified and healthy', async () => {
  const f = router((host) => host === 'a.example' ? new Response('', { status: 500 }) : ok('other'));
  const res = await run(f, MANUAL);
  assert.equal(res.statusCode, 502); assert.deepEqual(f.calls, ['a.example:a2']);
});

// ---- Login ---------------------------------------------------------------
async function doLogin(password, env = BASE) { return withEnv(env, async () => { const res = resp(); await login({ method: 'POST', body: { password }, headers: {} }, res); return res; }); }
test('login: correct password sets HttpOnly cookie; wrong/different-length passwords get the same generic 401', async () => {
  const good = await doLogin('correct horse battery staple');
  assert.equal(good.statusCode, 200); assert.match(good.headers['Set-Cookie'], /HttpOnly/);
  const bad1 = await doLogin('correct horse battery stapl3'); const bad2 = await doLogin('x');
  assert.equal(bad1.statusCode, 401); assert.equal(bad2.statusCode, 401);
  assert.deepEqual(bad1.data, bad2.data); assert.equal(bad1.headers['Set-Cookie'], undefined);
});
test('login: failure friction delay is applied (not claimed as a global rate limit)', async () => {
  const t = Date.now(); const res = await doLogin('nope', { ...BASE, LOGIN_FAILURE_DELAY_MS: '120' });
  assert.equal(res.statusCode, 401); assert.ok(Date.now() - t >= 100);
});
test('login: incomplete server configuration refuses to authenticate', async () => {
  const res = await doLogin('anything', { ...BASE, APP_PASSWORD: undefined }); assert.equal(res.statusCode, 503);
});
