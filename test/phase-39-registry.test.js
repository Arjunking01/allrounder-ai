import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryAdapter } from '../api/_lib/task-store.js';
import { recordCatalogue, recordInference, recordCapability, listRegistry, eligibleModels, statusOf } from '../api/_lib/model-registry.js';
test('catalogue alone is CATALOGUE_DISCOVERED, never inference-verified', async () => { const a = new MemoryAdapter(); await recordCatalogue(a, 'free', ['qwen-x']); const [e] = await listRegistry(a); assert.equal(e.status, 'CATALOGUE_DISCOVERED'); assert.deepEqual(eligibleModels([e]), []); });
test('successful text inference ≠ tool/vision/json capability', async () => {
  const a = new MemoryAdapter(); await recordCatalogue(a, 'free', ['m']); await recordInference(a, 'free', 'm', { ok: true, latencyMs: 400 }); const [e] = await listRegistry(a);
  assert.equal(e.status, 'INFERENCE_TESTED'); assert.equal(e.capabilities.vision.status, 'NOT_TESTED'); assert.equal(eligibleModels([e], ['vision']).length, 0); assert.equal(eligibleModels([e]).length, 1);
});
test('capability needs evidence; verified capability makes the model eligible only for that capability', async () => {
  const a = new MemoryAdapter(); await recordInference(a, 'p', 'm', { ok: true }); await assert.rejects(recordCapability(a, 'p', 'm', 'vision', { ok: true })); await assert.rejects(recordCapability(a, 'p', 'm', 'magic', { ok: true, evidence: 'x' }));
  await recordCapability(a, 'p', 'm', 'json_mode', { ok: true, evidence: 'returned valid JSON object for probe prompt' }); const l = await listRegistry(a);
  assert.equal(l[0].status, 'CAPABILITY_VERIFIED'); assert.equal(eligibleModels(l, ['json_mode']).length, 1); assert.equal(eligibleModels(l, ['tool_calling']).length, 0);
});
test('a failed inference marks UNAVAILABLE and excludes the model; concurrent updates do not lose writes', async () => {
  const a = new MemoryAdapter(); await recordInference(a, 'p', 'm', { ok: false, error: 'HTTP 429' }); assert.equal((await listRegistry(a))[0].status, 'UNAVAILABLE'); assert.equal(eligibleModels(await listRegistry(a)).length, 0);
  const b = new MemoryAdapter(); await Promise.all([recordCatalogue(b, 'p', ['m']), recordInference(b, 'p', 'm', { ok: true }), recordCapability(b, 'p', 'm', 'streaming', { ok: true, evidence: 'SSE chunks received' })]);
  const [e] = await listRegistry(b); assert.ok(e.catalogueSeenAt && e.inference.status === 'PASS' && e.capabilities.streaming.status === 'PASS');
});
test('statusOf default', () => assert.equal(statusOf(null), 'CONFIGURED'));
