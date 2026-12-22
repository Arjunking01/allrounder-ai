import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/models.js';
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
function makeRequest() {
  const sessionResponse = { headers: {}, setHeader(name, value) { this.headers[name] = value; } };
  setSession(sessionResponse);
  return { method: 'GET', headers: { cookie: sessionResponse.headers['Set-Cookie'].split(';')[0] } };
}
function makeResponse() {
  return { headers: {}, statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { this.data = data; return this; }, setHeader(name, value) { this.headers[name] = value; } };
}

test('model status respects configured allowlists and distinguishes catalogue from inference', async () => {
  await withEnv({
    SESSION_SECRET: 'models-test-secret',
    FREELLMAPI_BASE_URL: 'https://free.example/v1',
    FREELLMAPI_MODELS: 'blocked-model,qwen3.8-27b'
  }, async () => {
    const req = makeRequest();
    const res = makeResponse();
    const originalFetch = global.fetch;
    global.fetch = async url => {
      assert.equal(url, 'https://free.example/v1/models');
      return new Response(JSON.stringify({ data: [
        { id: 'blocked-model', available: false },
        { id: 'qwen3.8-27b', available: true },
        { id: 'not-allowlisted', available: true }
      ] }), { status: 200 });
    };
    try {
      await handler(req, res);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.data.providers[0].models, ['qwen3.8-27b']);
      assert.equal(res.data.providers[0].catalogReachable, true);
      assert.equal(res.data.providers[0].inferenceTested, false);
    } finally { global.fetch = originalFetch; }
  });
});
