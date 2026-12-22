// Phase 3.9-C planner diagnostics (MOCKED provider).
import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { parseModelPlan, diagnosePlan, extractJsonObject } from '../api/agent-plan.js';
import { setSession } from '../api/_lib/auth.js';

const ENV = { SESSION_SECRET: 'planner-39-secret', FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_API_KEY: 'planner-key-SECRET123456', FREELLMAPI_MODELS: 'demo-model' };
async function run(reply, body = { goal: 'Turn notes into bullets', input: 'a\nb' }, env = ENV) {
  const prev = Object.fromEntries(Object.keys(ENV).map(k => [k, process.env[k]])); for (const k of Object.keys(ENV)) delete process.env[k]; Object.assign(process.env, env);
  const sr = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(sr);
  const req = { method: 'POST', body, headers: { cookie: sr.headers['Set-Cookie'].split(';')[0] } };
  const res = { headers: {}, statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader() {} };
  const orig = global.fetch; let chatCalls = 0;
  global.fetch = async url => { if (String(url).endsWith('/models')) return new Response('{}', { status: 404 }); chatCalls++; return reply(); };
  try { await handler(req, res); } finally { global.fetch = orig; for (const [k, v] of Object.entries(prev)) v === undefined ? delete process.env[k] : (process.env[k] = v); }
  return { res, chatCalls };
}
const ok = content => () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const GOODPLAN = JSON.stringify({ summary: 's', steps: [{ toolId: 'text.analyze', inputSource: 'original', purpose: 'Measure it.' }] });

test('parser: tolerates <think> blocks, fences and surrounding prose', () => {
  assert.ok(parseModelPlan(`<think>hmm {not json}</think>\nHere you go:\n\`\`\`json\n${GOODPLAN}\n\`\`\`\nDone.`).value.steps);
  assert.equal(extractJsonObject('no json here'), null);
  assert.equal(parseModelPlan('').code, 'planner_empty_response'); assert.equal(parseModelPlan('{bad').code, 'planner_invalid_json');
});
test('diagnose: empty steps = unsupported goal; unknown tool = tool_not_allowed', () => {
  assert.equal(diagnosePlan({ summary: 'x', steps: [] }).code, 'planner_unsupported_goal');
  assert.equal(diagnosePlan({ steps: [{ toolId: 'shell.exec', inputSource: 'original', purpose: 'p' }] }).code, 'planner_tool_not_allowed');
  assert.equal(diagnosePlan({ steps: 'x' }).code, 'planner_invalid_schema');
});
test('planner success with decorated model output', async () => { const { res } = await run(ok(`<think>x</think>${GOODPLAN}`)); assert.equal(res.statusCode, 200); assert.equal(res.data.steps[0].toolId, 'text.analyze'); });
test('unsupported goal (model returns steps:[]) → 422 planner_unsupported_goal, no tools executed', async () => {
  const { res } = await run(ok('{"summary":"Unsupported request for current local tools.","steps":[]}'), { goal: 'Send messages to new leads', input: 'x' });
  assert.equal(res.statusCode, 422); assert.equal(res.data.code, 'planner_unsupported_goal'); assert.equal(res.data.toolsExecuted, false); assert.equal(res.data.stateChanged, false);
});
const CASES = [
  ['tool not on allowlist', ok('{"steps":[{"toolId":"shell.exec","inputSource":"original","purpose":"x"}]}'), 'planner_tool_not_allowed', 422],
  ['invalid schema', ok('{"steps":"nope"}'), 'planner_invalid_schema', 502],
  ['invalid JSON', ok('sorry I cannot'), 'planner_invalid_json', 502],
  ['empty content', ok(''), 'planner_empty_response', 502],
  ['HTTP 401', () => new Response('{}', { status: 401 }), 'planner_provider_auth_failed', 502],
  ['HTTP 429', () => new Response('{}', { status: 429 }), 'planner_provider_rate_limited', 429],
  ['HTTP 404 model', () => new Response('{}', { status: 404 }), 'planner_model_unsupported', 502],
  ['HTTP 500', () => new Response('{}', { status: 500 }), 'planner_provider_unreachable', 502],
  ['timeout', () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }, 'planner_timeout', 504],
  ['network error', () => { throw new TypeError('fetch failed'); }, 'planner_provider_unreachable', 502]
];
for (const [name, reply, code, status] of CASES) test(`planner failure: ${name} → ${code}`, async () => {
  const { res } = await run(reply); assert.equal(res.data.code, code); assert.equal(res.statusCode, status); assert.equal(res.data.toolsExecuted, false);
  assert.ok(!JSON.stringify(res.data).includes('SECRET123456'), 'credential leaked'); assert.ok(res.data.attempts.every(a => a.providerId && a.model && a.code));
});
test('no provider configured → 503 planner_no_provider', async () => {
  const { res } = await run(ok(GOODPLAN), undefined, { SESSION_SECRET: 'planner-39-secret' }); assert.equal(res.statusCode, 503); assert.equal(res.data.code, 'planner_no_provider');
});
test('bad input rejected with code and no provider call', async () => { const { res, chatCalls } = await run(ok(GOODPLAN), { goal: ' ', input: 'x' }); assert.equal(res.statusCode, 400); assert.equal(res.data.code, 'planner_invalid_goal'); assert.equal(chatCalls, 0); });
