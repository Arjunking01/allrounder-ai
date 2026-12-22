import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { buildPlannerAttempts, validateAgentPlan } from '../api/agent-plan.js';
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

test('AI plan validator accepts only allowlisted tools and valid dependencies', () => {
  assert.deepEqual(validateAgentPlan({ summary: 'Organise and measure', steps: [
    { toolId: 'text.to_bullets', inputSource: 'original', purpose: 'Convert the lines to bullets.' },
    { toolId: 'text.analyze', inputSource: 'previous_text', purpose: 'Measure the formatted notes.' }
  ] }).steps.length, 2);
  assert.equal(validateAgentPlan({ steps: [{ toolId: 'shell.exec', inputSource: 'original', purpose: 'Run command' }] }), null);
  assert.equal(validateAgentPlan({ steps: [{ toolId: 'text.analyze', inputSource: 'previous_text', purpose: 'Analyze prior result' }] }), null);
  assert.equal(validateAgentPlan({ steps: [{ toolId: 'text.analyze', inputSource: 'original', purpose: '' }] }), null);
  assert.equal(validateAgentPlan({ steps: [] }), null);
});

test('agent planner rejects invalid request before contacting provider', async () => {
  await withEnv({ SESSION_SECRET: 'planner-test-secret', FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_MODELS: 'demo-model' }, async () => {
    const req = makeRequest({ goal: ' ', input: 'some data' });
    const res = makeResponse();
    const originalFetch = global.fetch; let calls = 0;
    global.fetch = async () => { calls++; throw new Error('must not call'); };
    try { await handler(req, res); assert.equal(res.statusCode, 400); assert.equal(calls, 0); }
    finally { global.fetch = originalFetch; }
  });
});

test('agent planner returns a validated plan and never executes a tool', async () => {
  await withEnv({ SESSION_SECRET: 'planner-test-secret', FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_API_KEY: 'planner-server-secret', FREELLMAPI_MODELS: 'demo-model' }, async () => {
    const req = makeRequest({ goal: 'Turn notes into bullets and analyze them', input: 'alpha\nbeta' });
    const res = makeResponse();
    const originalFetch = global.fetch; const calls = [];
    global.fetch = async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'demo-model', available: true }] }), { status: 200 });
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summary: 'Format then measure.', steps: [
        { toolId: 'text.to_bullets', inputSource: 'original', purpose: 'Format the notes.' },
        { toolId: 'text.analyze', inputSource: 'previous_text', purpose: 'Measure the formatted notes.' }
      ] }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    try {
      await handler(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.data.steps.length, 2);
      const inferenceCalls = calls.filter(call => call.url.endsWith('/chat/completions'));
      assert.equal(inferenceCalls.length, 1);
      assert.equal(inferenceCalls[0].options.headers.Authorization, 'Bearer planner-server-secret');
      assert.equal(JSON.stringify(res.data).includes('planner-server-secret'), false);
      assert.equal(res.data.steps.some(step => step.toolId === 'shell.exec'), false);
    } finally { global.fetch = originalFetch; }
  });
});

test('agent planner rejects model proposals outside the local tool allowlist', async () => {
  await withEnv({ SESSION_SECRET: 'planner-test-secret', FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_MODELS: 'demo-model' }, async () => {
    const req = makeRequest({ goal: 'Do something', input: 'data' }); const res = makeResponse();
    const originalFetch = global.fetch;
    global.fetch = async url => String(url).endsWith('/models') ? new Response('', { status: 404 }) : new Response(JSON.stringify({ choices: [{ message: { content: '{"steps":[{"toolId":"shell.exec","inputSource":"original","purpose":"Run a command"}]}' } }] }), { status: 200 });
    try { await handler(req, res); assert.equal(res.statusCode, 422); assert.equal(res.data.code, 'planner_tool_not_allowed'); assert.equal(res.data.toolsExecuted, false); }
    finally { global.fetch = originalFetch; }
  });
});


test('planner attempts rotate across configured providers before trying a second model', () => {
  const first = { id: 'freellmapi' }; const second = { id: 'omniroute' };
  const attempts = buildPlannerAttempts([
    { provider: first, models: ['a1', 'a2', 'a3'] },
    { provider: second, models: ['b1', 'b2'] }
  ], 4);
  assert.deepEqual(attempts.map(item => `${item.provider.id}:${item.model}`), ['freellmapi:a1', 'omniroute:b1', 'freellmapi:a2', 'omniroute:b2']);
});
