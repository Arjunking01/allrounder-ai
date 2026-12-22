// MOCKED providers. Proves the evidence-first router is connected to real CORE/inference execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { routeAttempts, AGENT_NEEDS } from '../api/_lib/model-router.js';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { recordCatalogue, recordInference, recordCapability, listRegistry } from '../api/_lib/model-registry.js';
import { runInference } from '../api/_lib/inference.js';
import { makeInvoke } from '../api/_lib/core-runner.js';
const P = id => ({ id, name: id, base: `https://${id}.example/v1`, key: 'k' });
const A = (id, m) => ({ provider: P(id), model: m });
const ents = async fn => { const a = new MemoryAdapter(); await fn(a); return { a, e: await listRegistry(a) }; };

test('router: empty registry keeps original order and claims no evidence', () => { const r = routeAttempts([A('a', 'x'), A('b', 'y')], []); assert.deepEqual(r.attempts.map(x => x.model), ['x', 'y']); assert.match(r.decision.reason, /unknown/); });
test('router: catalogue-only model is NOT treated as inference-verified', async () => { const { e } = await ents(a => recordCatalogue(a, 'a', ['x'])); const r = routeAttempts([A('a', 'x')], e, { requires: ['vision'] }); assert.equal(r.blocked.code, 'no_verified_model'); assert.deepEqual(r.attempts, []); });
test('router: hard requirement needs inference PASS + capability PASS; text success alone is not enough', async () => {
  const { e } = await ents(async a => { await recordInference(a, 'a', 'x', { ok: true }); await recordInference(a, 'b', 'y', { ok: true }); await recordCapability(a, 'b', 'y', 'vision', { ok: true, evidence: 'described a test image correctly' }); });
  assert.deepEqual(routeAttempts([A('a', 'x'), A('b', 'y')], e, { requires: ['vision'] }).attempts.map(x => x.model), ['y']);
  assert.equal(routeAttempts([A('a', 'x')], e, { requires: ['vision'] }).blocked.code, 'no_verified_model');
});
test('router: failed inference demoted/excluded; all-failed falls back with a note, never hard-locks', async () => {
  const { e } = await ents(async a => { await recordInference(a, 'a', 'x', { ok: false, error: 'http_500' }); await recordInference(a, 'b', 'y', { ok: true, latencyMs: 300 }); });
  assert.deepEqual(routeAttempts([A('a', 'x'), A('b', 'y')], e).attempts.map(x => x.model), ['y']);
  const allBad = await ents(async a => { await recordInference(a, 'a', 'x', { ok: false }); }); const r = routeAttempts([A('a', 'x')], allBad.e); assert.equal(r.attempts.length, 1); assert.match(r.decision.reason, /failed recently/);
});
test('router: deterministic — verified+fast first, same input same output; preference ordering', async () => {
  const { e } = await ents(async a => { await recordInference(a, 'a', 'slow', { ok: true, latencyMs: 900 }); await recordInference(a, 'b', 'fast', { ok: true, latencyMs: 100 }); await recordInference(a, 'c', 'json', { ok: true, latencyMs: 800 }); await recordCapability(a, 'c', 'json', 'json_mode', { ok: true, evidence: 'ok' }); });
  const at = [A('a', 'slow'), A('b', 'fast'), A('c', 'json'), A('d', 'unknown')]; const o1 = routeAttempts(at, e, { prefers: ['json_mode'] }).attempts.map(x => x.model);
  assert.deepEqual(o1, ['json', 'fast', 'slow', 'unknown']); assert.deepEqual(routeAttempts(at, e, { prefers: ['json_mode'] }).attempts.map(x => x.model), o1);
});
test('router: reviewer independence — avoids the generator model when an alternative exists, flags when not', async () => {
  const r = routeAttempts([A('a', 'x'), A('b', 'y')], [], { avoid: ['a\u0000x'] }); assert.equal(r.attempts[0].model, 'y'); assert.equal(r.independent, true);
  const only = routeAttempts([A('a', 'x')], [], { avoid: ['a\u0000x'] }); assert.equal(only.independent, false);
});
test('agent needs: verification requires independence; no agent has a hard need that would lock a fresh deployment', () => { assert.equal(AGENT_NEEDS.verification.independent, true); assert.ok(Object.values(AGENT_NEEDS).every(n => !(n.requires || []).length)); });

// ---- real execution path: runInference + makeInvoke with a mocked gateway ----
async function withGateway(handler, fn) {
  const prev = { ...process.env }; Object.assign(process.env, { FREELLMAPI_BASE_URL: 'https://gw.example/v1', FREELLMAPI_API_KEY: 'k-test', FREELLMAPI_MODELS: '' }); const orig = global.fetch; const calls = [];
  global.fetch = async (url, init = {}) => { if (String(url).endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'slow-m' }, { id: 'fast-m' }, { id: 'bad-m' }] }), { status: 200 }); const body = JSON.parse(init.body); calls.push(body.model); return handler(body); };
  try { return await fn(calls); } finally { global.fetch = orig; process.env = prev; }
}
const okBody = t => new Response(JSON.stringify({ choices: [{ message: { content: t } }], usage: { total_tokens: 4 } }), { status: 200 });
test('execution: registry evidence reorders real attempts; chosen model + reason reported; outcomes recorded', async () => {
  const reg = new MemoryAdapter(); await recordInference(reg, 'freellmapi', 'fast-m', { ok: true, latencyMs: 50 }); await recordInference(reg, 'freellmapi', 'bad-m', { ok: false, error: 'http_500' });
  await withGateway(() => okBody('hi'), async calls => {
    const r = await runInference({ messages: [{ role: 'user', content: 'x' }], mode: 'auto', registry: reg }); assert.equal(r.status, 200); assert.equal(calls[0], 'fast-m'); assert.equal(r.body.model, 'fast-m'); assert.match(r.body.routingDecision.reason, /inference verified/);
  });
  const e = (await listRegistry(reg)).find(x => x.modelId === 'fast-m'); assert.equal(e.inference.status, 'PASS');
});
test('execution: a failing model is recorded FAIL, fallback is bounded, and the next call demotes it', async () => {
  const reg = new MemoryAdapter(); await withGateway(b => b.model === 'slow-m' ? new Response('{}', { status: 500 }) : okBody('ok'), async calls => {
    const r1 = await runInference({ messages: [{ role: 'user', content: 'x' }], mode: 'auto', registry: reg }); assert.equal(r1.status, 200); assert.ok(calls.length <= 4);
    const failed = (await listRegistry(reg)).filter(x => x.inference.status === 'FAIL').map(x => x.modelId); assert.ok(failed.includes('slow-m'));
    calls.length = 0; await runInference({ messages: [{ role: 'user', content: 'x' }], mode: 'auto', registry: reg }); assert.notEqual(calls[0], 'slow-m');
  });
});
test('execution: hard requirement with no verified model → honest block, NO provider call', async () => {
  const reg = new MemoryAdapter(); await withGateway(() => okBody('x'), async calls => { const r = await runInference({ messages: [{ role: 'user', content: 'x' }], mode: 'auto', registry: reg, requires: ['vision'] }); assert.equal(r.status, 422); assert.equal(r.body.code, 'no_verified_model'); assert.equal(calls.length, 0); });
});
test('execution: manual mode never reorders or substitutes even with registry evidence', async () => {
  const reg = new MemoryAdapter(); await recordInference(reg, 'freellmapi', 'fast-m', { ok: true, latencyMs: 1 });
  await withGateway(() => okBody('m'), async calls => { const r = await runInference({ messages: [{ role: 'user', content: 'x' }], mode: 'manual', providerId: 'freellmapi', model: 'slow-m', registry: reg }); assert.equal(r.status, 200); assert.deepEqual(calls, ['slow-m']); });
});
test('execution via CORE invoke: the verification agent is routed away from the generator model and flagged independent', async () => {
  const reg = new MemoryAdapter(); await recordInference(reg, 'freellmapi', 'fast-m', { ok: true, latencyMs: 10 }); await recordInference(reg, 'freellmapi', 'slow-m', { ok: true, latencyMs: 900 });
  await withGateway(() => okBody('{}'), async () => {
    const invoke = makeInvoke({ mode: 'auto' }, Date.now() + 50000, undefined, { registry: reg });
    const gen = await invoke({ agent: 'coding', system: 's', prompt: 'p', maxTokens: 50 }); assert.equal(gen.model, 'fast-m');
    const rev = await invoke({ agent: 'verification', system: 's', prompt: 'p', maxTokens: 50 }); assert.notEqual(rev.model, gen.model); assert.equal(rev.independent, true);
  });
});
