import test from 'node:test';
import assert from 'node:assert/strict';
import chat from '../api/chat.js';
import models from '../api/models.js';
import { setSession } from '../api/_lib/auth.js';
import { discoverProviderStatus, catalogueFallbackPolicy, buildProviderAttempts, getProviders, extractContent, sanitizeUsage } from '../api/_lib/gateway.js';

const SECRET = 'phase-207-session-secret-0123456789';
async function withEnv(values, fn) {
  const prev = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(values)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
function req(body, method = 'POST') {
  const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } };
  setSession(r);
  return { method, body, headers: { cookie: r.headers['Set-Cookie'].split(';')[0] } };
}
function resp() { return { headers: {}, statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader(n, v) { this.headers[n] = v; } }; }
async function withFetch(fn, body) { const orig = global.fetch; global.fetch = fn; try { return await body(); } finally { global.fetch = orig; } }
const ok = content => new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 3, secret: 'x' } }), { status: 200 });
const cat = ids => new Response(JSON.stringify({ data: ids.map(id => ({ id })) }), { status: 200 });
const P = (models = ['m1', 'm2']) => ({ id: 'freellmapi', base: 'https://gw.example/v1', key: 'k', models });
const BASE = { SESSION_SECRET: SECRET, FREELLMAPI_BASE_URL: 'https://a.example/v1', FREELLMAPI_API_KEY: 'sk-a', FREELLMAPI_MODELS: 'a1,a2', OMNIROUTE_BASE_URL: 'https://b.example/v1', OMNIROUTE_API_KEY: 'sk-b', OMNIROUTE_MODELS: 'b1,b2', CUSTOM_GATEWAY_BASE_URL: undefined, ENABLE_VERCEL_AI_GATEWAY: undefined, AI_GATEWAY_API_KEY: 'gw-key' };

// ---- Discovery matrix -------------------------------------------------
test('catalogue network failure and timeout fall back to labelled unverified allowlist', async () => {
  for (const err of [new TypeError('down'), Object.assign(new Error('t'), { name: 'TimeoutError' })]) {
    const s = await withFetch(async () => { throw err; }, () => discoverProviderStatus(P()));
    assert.deepEqual(s.models, ['m1', 'm2']);
    assert.equal(s.source, 'configured_allowlist_offline');
    assert.equal(s.verified, false); assert.equal(s.usedLiveCatalogue, false); assert.equal(s.fallbackUsed, true);
    assert.equal(s.inferenceTested, false);
  }
});
for (const [status, allow] of [[401, false], [402, false], [403, false], [400, false], [404, true], [405, true], [408, true], [429, true], [500, true], [503, true]]) {
  test(`catalogue HTTP ${status} ${allow ? 'falls back (unverified)' : 'yields no models'}`, async () => {
    const s = await withFetch(async () => new Response('x', { status }), () => discoverProviderStatus(P()));
    assert.equal(s.catalogueStatus, `catalogue_http_${status}`);
    assert.equal(s.httpStatus, status);
    assert.equal(s.verified, false);
    assert.equal(s.models.length > 0, allow);
    if (allow) { assert.equal(s.source, 'configured_allowlist_offline'); assert.equal(s.fallbackUsed, true); } else assert.equal(s.source, `catalogue_http_${status}`);
  });
}
test('HTTP 200 + invalid JSON never restores configured models', async () => {
  const s = await withFetch(async () => new Response('<html>', { status: 200 }), () => discoverProviderStatus(P()));
  assert.equal(s.source, 'catalogue_invalid_json'); assert.deepEqual(s.models, []); assert.equal(s.fallbackUsed, false);
});
test('HTTP 200 + invalid schema never restores configured models', async () => {
  for (const body of [{ choices: [] }, { data: 'nope' }, { data: [1, 2, null] }, { data: [{ name: 'x' }] }]) {
    const s = await withFetch(async () => new Response(JSON.stringify(body), { status: 200 }), () => discoverProviderStatus(P()));
    assert.equal(s.source, 'catalogue_invalid_schema', JSON.stringify(body)); assert.deepEqual(s.models, []);
  }
});
test('HTTP 200 + empty catalogue yields live_empty and no stale fallback', async () => {
  const s = await withFetch(async () => cat([]), () => discoverProviderStatus(P()));
  assert.equal(s.source, 'live_empty'); assert.deepEqual(s.models, []); assert.equal(s.catalogParsed, true);
});
test('empty allowlist intersection yields no models', async () => {
  const s = await withFetch(async () => cat(['other']), () => discoverProviderStatus(P()));
  assert.equal(s.source, 'live_empty_intersection'); assert.deepEqual(s.models, []);
});
test('oversized catalogue is rejected, not truncated into a fallback', async () => {
  const s = await withFetch(async () => new Response('{"data":[' + '{"id":"x"},'.repeat(40000) + '{"id":"y"}]}', { status: 200 }), () => discoverProviderStatus(P()));
  assert.equal(s.source, 'catalogue_response_too_large'); assert.deepEqual(s.models, []);
});
test('live catalogue marks models verified; duplicates removed', async () => {
  const s = await withFetch(async () => cat(['m2', 'm2', 'm1']), () => discoverProviderStatus(P(['m1', 'm1', 'm2'])));
  assert.deepEqual(s.models, ['m1', 'm2']); assert.equal(s.verified, true); assert.equal(s.source, 'live_intersect_allowlist');
});
test('fallback policy matrix is exported and consistent', () => {
  assert.equal(catalogueFallbackPolicy('catalogue_invalid_json').allow, false);
  assert.equal(catalogueFallbackPolicy('catalogue_http_401').allow, false);
  assert.equal(catalogueFallbackPolicy('catalogue_http_404').allow, true);
  assert.equal(catalogueFallbackPolicy('live_empty').allow, false);
});
test('no allowlist + catalogue failure yields no models', async () => {
  const s = await withFetch(async () => new Response('x', { status: 503 }), () => discoverProviderStatus(P([])));
  assert.deepEqual(s.models, []);
});

// ---- Attempt building -------------------------------------------------
test('attempts: verified tier first, interleaved, de-duplicated, bounded', () => {
  const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' };
  const att = buildProviderAttempts([
    { provider: c, models: ['c1', 'c2'], verified: false },
    { provider: a, models: ['a1', 'a1', 'a2'], verified: true },
    { provider: b, models: ['b1'], verified: true }
  ], 5);
  assert.deepEqual(att.map(x => `${x.provider.id}:${x.model}`), ['a:a1', 'b:b1', 'a:a2', 'c:c1', 'c:c2']);
  assert.equal(att.length, 5);
  assert.equal(buildProviderAttempts([{ provider: a, models: ['1', '2', '3'], verified: true }], 2).length, 2);
});
test('extractContent/sanitizeUsage', () => {
  assert.equal(extractContent({ choices: [{ message: { content: [{ type: 'text', text: 'hi' }, { type: 'text', text: '!' }] } }] }), 'hi!');
  assert.equal(extractContent({ choices: [] }), null);
  assert.deepEqual(sanitizeUsage({ total_tokens: 5, evil: 'x', prompt_tokens: -1 }), { total_tokens: 5 });
  assert.equal(sanitizeUsage('x'), null);
});

// ---- Gateway opt-in ---------------------------------------------------
test('Vercel gateway credentials alone never activate it', async () => {
  await withEnv({ ...BASE, ENABLE_VERCEL_AI_GATEWAY: undefined }, () => assert.equal(getProviders().some(p => p.id === 'vercel'), false));
  await withEnv({ ...BASE, ENABLE_VERCEL_AI_GATEWAY: 'false' }, () => assert.equal(getProviders().some(p => p.id === 'vercel'), false));
  await withEnv({ ...BASE, ENABLE_VERCEL_AI_GATEWAY: 'TRUE' }, () => assert.equal(getProviders().some(p => p.id === 'vercel'), false));
  await withEnv({ ...BASE, ENABLE_VERCEL_AI_GATEWAY: 'true' }, () => assert.equal(getProviders().some(p => p.id === 'vercel'), true));
});

// ---- Automatic routing integration -------------------------------------
function gateway(routes) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const u = String(url); const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url: u, model: body?.model, auth: opts.headers?.Authorization });
    for (const [pattern, handler] of routes) if (u.includes(pattern) && (!handler.model || handler.model === body?.model)) return handler.res(body);
    throw new TypeError('no route ' + u);
  };
  fn.calls = calls; return fn;
}
const inferCalls = f => f.calls.filter(c => c.url.endsWith('/chat/completions'));
const msg = [{ role: 'user', content: 'hello' }];

test('auto: live catalogue models answer; response reports actual provider/model and verification', async () => {
  const f = gateway([['a.example/v1/models', { res: () => cat(['a1']) }], ['b.example/v1/models', { res: () => cat(['b1']) }], ['/chat/completions', { res: () => ok('answer') }]]);
  await withEnv(BASE, () => withFetch(f, async () => {
    const res = resp(); await chat(req({ messages: msg }), res);
    assert.equal(res.statusCode, 200); assert.equal(res.data.content, 'answer');
    assert.equal(res.data.routing, 'auto'); assert.equal(res.data.catalogueVerified, true); assert.equal(res.data.inferenceVerified, true);
    assert.equal(res.data.providerId, 'freellmapi'); assert.equal(res.data.model, 'a1');
    assert.deepEqual(res.data.usage, { total_tokens: 3 });
    assert.equal(JSON.stringify(res.data).includes('sk-a'), false);
  }));
});
test('auto: catalogue 404 but inference works -> unverified candidates still answer, labelled', async () => {
  const f = gateway([['/models', { res: () => new Response('', { status: 404 }) }], ['/chat/completions', { res: () => ok('fine') }]]);
  await withEnv(BASE, () => withFetch(f, async () => {
    const res = resp(); await chat(req({ messages: msg }), res);
    assert.equal(res.statusCode, 200); assert.equal(res.data.catalogueVerified, false); assert.equal(res.data.catalogueSource, 'configured_allowlist_offline');
  }));
});
test('auto: catalogue 200 but inference fails -> 502 with classified attempts, bounded, no duplicates', async () => {
  const f = gateway([['a.example/v1/models', { res: () => cat(['a1', 'a2']) }], ['b.example/v1/models', { res: () => cat(['b1', 'b2']) }], ['/chat/completions', { res: () => new Response('boom', { status: 500 }) }]]);
  await withEnv({ ...BASE, FREELLMAPI_MODELS: 'a1,a1,a2' }, () => withFetch(f, async () => {
    const res = resp(); await chat(req({ messages: msg }), res);
    assert.equal(res.statusCode, 502); assert.equal(res.data.code, 'all_attempts_failed');
    const calls = inferCalls(f); assert.equal(calls.length, 4);
    assert.equal(new Set(calls.map(c => c.url + c.model)).size, 4);
    assert.ok(res.data.attempts.every(a => a.kind === 'http_500'));
  }));
});
test('auto: invalid catalogue + empty live catalogue produce no inference at all', async () => {
  for (const catRes of [() => new Response('<x>', { status: 200 }), () => new Response('{"data":{}}', { status: 200 }), () => cat([]), () => cat(['zzz'])]) {
    const f = gateway([['/models', { res: catRes }], ['/chat/completions', { res: () => ok('must not') }]]);
    await withEnv(BASE, () => withFetch(f, async () => {
      const res = resp(); await chat(req({ messages: msg }), res);
      assert.equal(res.statusCode, 503); assert.equal(inferCalls(f).length, 0);
    }));
  }
});
test('auto: 401 skips provider; 403 is model-scoped; next provider answers', async () => {
  const f = gateway([['/models', { res: () => new Response('', { status: 404 }) }], ['a.example/v1/chat', { res: () => new Response('', { status: 401 }) }], ['b.example/v1/chat', { res: () => ok('from b') }]]);
  await withEnv(BASE, () => withFetch(f, async () => {
    const res = resp(); await chat(req({ messages: msg }), res);
    assert.equal(res.statusCode, 200); assert.equal(res.data.providerId, 'omniroute');
    assert.equal(inferCalls(f).filter(c => c.url.startsWith('https://a.example')).length, 1);
  }));
  const f2 = gateway([['/models', { res: () => new Response('', { status: 404 }) }], ['a.example/v1/chat', { res: body => body.model === 'a1' ? new Response('', { status: 403 }) : ok('a2 ok') }]]);
  await withEnv({ ...BASE, OMNIROUTE_BASE_URL: undefined }, () => withFetch(f2, async () => {
    const res = resp(); await chat(req({ messages: msg }), res);
    assert.equal(res.statusCode, 200); assert.equal(res.data.model, 'a2'); assert.equal(res.data.fallbackCount, 1);
  }));
});
test('auto: malformed, empty and oversized inference responses fall through and are classified', async () => {
  const bodies = [() => new Response('{{', { status: 200 }), () => ok('   '), () => ok('x'.repeat(120001)), () => new Response('{"choices":[]}', { status: 200 })];
  let i = 0;
  const f = gateway([['/models', { res: () => new Response('', { status: 404 }) }], ['/chat/completions', { res: () => bodies[i++ % 4]() }]]);
  await withEnv(BASE, () => withFetch(f, async () => {
    const res = resp(); await chat(req({ messages: msg }), res);
    assert.equal(res.statusCode, 502);
    assert.deepEqual(res.data.attempts.map(a => a.kind), ['invalid_json', 'empty_response', 'response_too_large', 'empty_response']);
  }));
});
test('auto: timeout and 429 are classified and retried on the next candidate', async () => {
  let n = 0;
  const f = gateway([['/models', { res: () => new Response('', { status: 404 }) }], ['/chat/completions', { res: () => { n++; if (n === 1) throw Object.assign(new Error('t'), { name: 'TimeoutError' }); if (n === 2) return new Response('', { status: 429 }); return ok('third'); } }]]);
  await withEnv(BASE, () => withFetch(f, async () => {
    const res = resp(); await chat(req({ messages: msg }), res);
    assert.equal(res.statusCode, 200); assert.equal(res.data.content, 'third'); assert.equal(res.data.fallbackCount, 2);
  }));
});

// ---- Manual routing ----------------------------------------------------
test('manual: uses exactly the selected provider/model and never switches on failure', async () => {
  const f = gateway([['/models', { res: () => cat(['a1', 'a2']) }], ['/chat/completions', { res: () => new Response('', { status: 500 }) }]]);
  await withEnv(BASE, () => withFetch(f, async () => {
    const res = resp(); await chat(req({ messages: msg, mode: 'manual', providerId: 'freellmapi', model: 'a2' }), res);
    assert.equal(res.statusCode, 502); assert.equal(res.data.retryable, true);
    const calls = inferCalls(f); assert.equal(calls.length, 1); assert.equal(calls[0].model, 'a2'); assert.ok(calls[0].url.startsWith('https://a.example'));
    assert.match(res.data.error, /no other model was tried/i);
  }));
});
test('manual: unavailable model returns a clear 400 and sends nothing', async () => {
  const f = gateway([['/models', { res: () => cat(['a1']) }], ['/chat/completions', { res: () => ok('no') }]]);
  await withEnv(BASE, () => withFetch(f, async () => {
    const res = resp(); await chat(req({ messages: msg, mode: 'manual', providerId: 'freellmapi', model: 'a2' }), res);
    assert.equal(res.statusCode, 400); assert.equal(res.data.code, 'model_unavailable'); assert.equal(inferCalls(f).length, 0);
    const res2 = resp(); await chat(req({ messages: msg, mode: 'manual', providerId: 'nope', model: 'a1' }), res2);
    assert.equal(res2.statusCode, 400);
  }));
});
test('manual: user retry succeeds after a transient failure (prompt resent identically)', async () => {
  let n = 0; const seen = [];
  const f = gateway([['/models', { res: () => cat(['a1']) }], ['/chat/completions', { res: body => { seen.push(JSON.stringify(body.messages)); return n++ === 0 ? new Response('', { status: 503 }) : ok('retry ok'); } }]]);
  const payload = { messages: [{ role: 'user', content: 'keep me\n[attachment: data.csv]\na,b' }], mode: 'manual', providerId: 'freellmapi', model: 'a1' };
  await withEnv(BASE, () => withFetch(f, async () => {
    const r1 = resp(); await chat(req(payload), r1); assert.equal(r1.statusCode, 502);
    const r2 = resp(); await chat(req(payload), r2); assert.equal(r2.statusCode, 200);
    assert.equal(seen[0], seen[1]); assert.ok(seen[0].includes('data.csv'));
  }));
});
test('manual with provider-wide catalogue 401 does not silently route elsewhere', async () => {
  const f = gateway([['a.example/v1/models', { res: () => new Response('', { status: 401 }) }], ['/chat/completions', { res: () => ok('no') }]]);
  await withEnv(BASE, () => withFetch(f, async () => {
    const res = resp(); await chat(req({ messages: msg, mode: 'manual', providerId: 'freellmapi', model: 'a1' }), res);
    assert.equal(res.statusCode, 400); assert.equal(res.data.catalogueStatus, 'catalogue_http_401'); assert.equal(inferCalls(f).length, 0);
  }));
});

// ---- Models endpoint ----------------------------------------------------
test('models endpoint exposes structured status and never claims inference was tested', async () => {
  const f = gateway([['a.example/v1/models', { res: () => new Response('', { status: 503 }) }], ['b.example/v1/models', { res: () => new Response('nope', { status: 200 }) }]]);
  await withEnv(BASE, () => withFetch(f, async () => {
    const res = resp(); await models(req(null, 'GET'), res);
    assert.equal(res.statusCode, 200);
    const [a, b] = res.data.providers;
    assert.equal(a.catalogueStatus, 'catalogue_http_503'); assert.equal(a.fallbackUsed, true); assert.equal(a.verified, false);
    assert.equal(b.source, 'catalogue_invalid_json'); assert.deepEqual(b.models, []);
    assert.ok(res.data.providers.every(p => p.inferenceTested === false));
    assert.equal(JSON.stringify(res.data).includes('sk-'), false);
  }));
});
test('chat and models reject unauthenticated and cross-origin requests', async () => {
  await withEnv(BASE, async () => {
    const r1 = resp(); await chat({ method: 'POST', body: { messages: msg }, headers: {} }, r1); assert.equal(r1.statusCode, 401);
    const r2 = resp(); await models({ method: 'GET', headers: {} }, r2); assert.equal(r2.statusCode, 401);
    const r3 = resp(); const rq = req({ messages: msg }); rq.headers.origin = 'https://evil.example'; rq.headers.host = 'app.example'; await chat(rq, r3); assert.equal(r3.statusCode, 403);
  });
});
test('oversized request body is rejected before any upstream call', async () => {
  const f = gateway([]);
  await withEnv(BASE, () => withFetch(f, async () => {
    const res = resp(); await chat(req({ messages: [{ role: 'user', content: 'x'.repeat(140000) }] }), res);
    assert.equal(res.statusCode, 413); assert.equal(f.calls.length, 0);
  }));
});
