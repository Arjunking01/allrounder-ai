import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/chat.js';
import { setSession } from '../api/_lib/auth.js';

function withEnv(values, fn) {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  return Promise.resolve().then(fn).finally(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}
function makeRequest(body, method = 'POST') {
  const sessionResponse = { headers: {}, setHeader(name, value) { this.headers[name] = value; } };
  setSession(sessionResponse);
  return { method, body, headers: { cookie: sessionResponse.headers['Set-Cookie'].split(';')[0] } };
}
function makeResponse() {
  return { headers: {}, statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { this.data = data; return this; }, setHeader(name, value) { this.headers[name] = value; } };
}

// The test uses the real session helper; keep the cookie in the response stub.
test('chat route rejects invalid requests before contacting a gateway', async () => {
  await withEnv({ SESSION_SECRET: 'test-secret-for-chat-route', FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_MODELS: 'demo-model' }, async () => {
    const req = makeRequest({ messages: [{ role: 'system', content: 'bad'.repeat(7000) }] });
    const res = makeResponse();
    const originalFetch = global.fetch;
    let calls = 0;
    global.fetch = async () => { calls++; throw new Error('must not be called'); };
    try {
      await handler(req, res);
      assert.equal(res.statusCode, 400);
      assert.equal(calls, 0);
    } finally { global.fetch = originalFetch; }
  });
});

test('chat route returns model output from an authenticated configured gateway', async () => {
  await withEnv({ SESSION_SECRET: 'test-secret-for-chat-route', FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_API_KEY: 'server-only-test-secret', FREELLMAPI_MODELS: 'demo-model' }, async () => {
    const req = makeRequest({ messages: [{ role: 'user', content: 'hello' }], mode: 'manual', providerId: 'freellmapi', model: 'demo-model' });
    const res = makeResponse();
    const originalFetch = global.fetch;
    let captured;
    global.fetch = async (url, options) => {
      if (String(url).endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'demo-model' }] }), { status: 200 });
      captured = { url, options };
      return new Response(JSON.stringify({ choices: [{ message: { content: 'hello back' } }], usage: { total_tokens: 4 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    try {
      await handler(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.data.content, 'hello back');
      assert.equal(captured.options.headers.Authorization, 'Bearer server-only-test-secret');
      assert.equal(JSON.stringify(res.data).includes('server-only-test-secret'), false);
    } finally { global.fetch = originalFetch; }
  });
});

test('chat route sanitizes provider error bodies', async () => {
  await withEnv({ SESSION_SECRET: 'test-secret-for-chat-route', FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_MODELS: 'demo-model' }, async () => {
    const req = makeRequest({ messages: [{ role: 'user', content: 'hello' }], mode: 'manual', providerId: 'freellmapi', model: 'demo-model' });
    const res = makeResponse();
    const originalFetch = global.fetch;
    global.fetch = async () => new Response(JSON.stringify({ error: { message: 'private provider detail and upstream secret' } }), { status: 503 });
    try {
      await handler(req, res);
      assert.equal(res.statusCode, 502);
      assert.equal(res.data.attempts[0].kind, 'http_503');
      assert.equal(JSON.stringify(res.data).includes('upstream secret'), false);
    } finally { global.fetch = originalFetch; }
  });
});


test('automatic chat discovery skips models marked unavailable by FreeLLMAPI', async () => {
  await withEnv({ SESSION_SECRET: 'test-secret-for-chat-route', FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_API_KEY: 'server-only-test-secret', FREELLMAPI_MODELS: '', VERCEL_OIDC_TOKEN: 'auto-injected-oidc-token' }, async () => {
    const req = makeRequest({ messages: [{ role: 'user', content: 'hello' }], mode: 'auto' });
    const res = makeResponse();
    const originalFetch = global.fetch;
    const calls = [];
    global.fetch = async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith('/models')) return new Response(JSON.stringify({ data: [
        { id: 'no-key-model', available: false, unavailable_reason: 'no_key' },
        { id: 'gpt-oss-120b', available: true }
      ] }), { status: 200 });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'verified' } }] }), { status: 200 });
    };
    try {
      await handler(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.data.model, 'gpt-oss-120b');
      assert.equal(res.data.providerId, 'freellmapi');
      assert.equal(calls.length, 2);
      assert.equal(calls[1].url, 'https://gateway.example/v1/chat/completions');
    } finally { global.fetch = originalFetch; }
  });
});


test('automatic routing skips unavailable configured models and falls back across providers', async () => {
  await withEnv({
    SESSION_SECRET: 'test-secret-for-chat-route',
    FREELLMAPI_BASE_URL: 'https://free.example/v1',
    FREELLMAPI_MODELS: 'blocked-model,free-model,free-secondary',
    FREELLMAPI_PRIORITY: '1',
    OMNIROUTE_BASE_URL: 'https://omni.example/v1',
    OMNIROUTE_MODELS: 'omni-model',
    OMNIROUTE_PRIORITY: '2'
  }, async () => {
    const req = makeRequest({ messages: [{ role: 'user', content: 'hello' }], mode: 'auto' });
    const res = makeResponse();
    const originalFetch = global.fetch;
    const calls = [];
    global.fetch = async (url, options = {}) => {
      calls.push({ url, options });
      if (url === 'https://free.example/v1/models') return new Response(JSON.stringify({ data: [
        { id: 'blocked-model', available: false },
        { id: 'free-model', available: true },
        { id: 'free-secondary', available: true }
      ] }), { status: 200 });
      if (url === 'https://omni.example/v1/models') return new Response(JSON.stringify({ data: [
        { id: 'omni-model', available: true }
      ] }), { status: 200 });
      if (url === 'https://free.example/v1/chat/completions') return new Response(JSON.stringify({ error: { message: 'temporarily unavailable' } }), { status: 503 });
      if (url === 'https://omni.example/v1/chat/completions') return new Response(JSON.stringify({ choices: [{ message: { content: 'fallback succeeded' } }] }), { status: 200 });
      throw new Error(`Unexpected URL ${url}`);
    };
    try {
      await handler(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.data.content, 'fallback succeeded');
      assert.equal(res.data.providerId, 'omniroute');
      assert.equal(res.data.model, 'omni-model');
      const inferenceCalls = calls.filter(call => call.url.endsWith('/chat/completions'));
      assert.deepEqual(inferenceCalls.map(call => call.url), [
        'https://free.example/v1/chat/completions',
        'https://omni.example/v1/chat/completions'
      ]);
      assert.equal(res.data.fallbackCount, 1);
    } finally { global.fetch = originalFetch; }
  });
});


test('manual chat rejects a model outside the configured and available allowlist', async () => {
  await withEnv({
    SESSION_SECRET: 'test-secret-for-chat-route',
    FREELLMAPI_BASE_URL: 'https://free.example/v1',
    FREELLMAPI_MODELS: 'allowed-model'
  }, async () => {
    const req = makeRequest({ messages: [{ role: 'user', content: 'hello' }], mode: 'manual', providerId: 'freellmapi', model: 'unlisted-model' });
    const res = makeResponse();
    const originalFetch = global.fetch;
    const calls = [];
    global.fetch = async url => {
      calls.push(url);
      return new Response(JSON.stringify({ data: [{ id: 'allowed-model', available: true }] }), { status: 200 });
    };
    try {
      await handler(req, res);
      assert.equal(res.statusCode, 400);
      assert.match(res.data.error, /not available/);
      assert.deepEqual(calls, ['https://free.example/v1/models']);
    } finally { global.fetch = originalFetch; }
  });
});
