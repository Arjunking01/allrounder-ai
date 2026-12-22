import test from 'node:test';
import assert from 'node:assert/strict';
import { getProviders, normalizeBaseUrl, validateChatInput, requestTimeout, availableModelIds, selectAvailableModels, buildProviderAttempts, discoverProviderModels } from '../api/_lib/gateway.js';

test('gateway URLs accept HTTP(S) roots and reject credential-bearing or malformed URLs', () => {
  assert.equal(normalizeBaseUrl('https://example.com/v1/'), 'https://example.com/v1');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:3001/v1'), 'http://127.0.0.1:3001/v1');
  assert.equal(normalizeBaseUrl('javascript:alert(1)'), null);
  assert.equal(normalizeBaseUrl('https://user:pass@example.com/v1'), null);
  assert.equal(normalizeBaseUrl('not a url'), null);
});

test('Vercel AI Gateway is opt-in even if a key is present', () => {
  const disabled = getProviders({ AI_GATEWAY_API_KEY: 'not-a-real-key', VERCEL_OIDC_TOKEN: 'auto-injected-token', FREELLMAPI_BASE_URL: 'https://free.example/v1' });
  assert.deepEqual(disabled.map(p => p.id), ['freellmapi']);
  const enabled = getProviders({ ENABLE_VERCEL_AI_GATEWAY: 'true', AI_GATEWAY_API_KEY: 'not-a-real-key', AI_GATEWAY_PRIORITY: '0' });
  assert.deepEqual(enabled.map(p => p.id), ['vercel']);
});

test('model discovery excludes explicitly unavailable models and preserves legacy catalogues', () => {
  assert.deepEqual(availableModelIds({ data: [
    { id: 'blocked-model', available: false },
    { id: 'gpt-oss-120b', available: true },
    { id: 'legacy-model' },
    { id: '', available: true },
    { id: 'x'.repeat(201), available: true }
  ] }), ['gpt-oss-120b', 'legacy-model']);
  assert.deepEqual(availableModelIds({ data: [] }), []);
  assert.deepEqual(availableModelIds({}), []);
});

test('providers are sorted by priority and model lists are bounded', () => {
  const providers = getProviders({
    FREELLMAPI_BASE_URL: 'https://free.example/v1', FREELLMAPI_PRIORITY: '8',
    OMNIROUTE_BASE_URL: 'https://omni.example/v1', OMNIROUTE_PRIORITY: '2',
    OMNIROUTE_MODELS: Array.from({ length: 40 }, (_, i) => `m${i}`).join(',')
  });
  assert.deepEqual(providers.map(p => p.id), ['omniroute', 'freellmapi']);
  assert.equal(providers[0].models.length, 30);
});

test('chat input validates roles, message size, routing and temperature', () => {
  const valid = { messages: [{ role: 'user', content: 'hello' }] };
  assert.equal(validateChatInput(valid).value.messages.length, 1);
  assert.ok(validateChatInput({ messages: [{ role: 'tool', content: 'x' }] }).error);
  assert.ok(validateChatInput({ messages: [{ role: 'user', content: 'x'.repeat(20001) }] }).error);
  assert.ok(validateChatInput({ messages: [{ role: 'user', content: 'x'.repeat(20000) }, { role: 'user', content: 'x'.repeat(20000) }, { role: 'user', content: 'x'.repeat(20001) }] }).error);
  assert.ok(validateChatInput({ ...valid, mode: 'surprise' }).error);
  assert.ok(validateChatInput({ ...valid, temperature: 2 }).error);
  assert.ok(validateChatInput({ ...valid, temperature: '0.5' }).error);
  const sanitized = validateChatInput({ messages: [{ role: 'user', content: 'ok', apiKey: 'do-not-forward' }] });
  assert.deepEqual(sanitized.value.messages[0], { role: 'user', content: 'ok' });
  assert.ok(validateChatInput({ ...valid, mode: 'manual', providerId: 'x', model: '' }).error);
});

test('request timeout is clamped to a safe function budget', () => {
  assert.equal(requestTimeout({ AI_TIMEOUT_MS: '999999' }), 15000);
  assert.equal(requestTimeout({ AI_TIMEOUT_MS: '1' }), 3000);
  assert.equal(requestTimeout({ AI_TIMEOUT_MS: 'bad' }), 12000);
});

test('upstream JSON reader enforces a streaming byte limit', async () => {
  const { readJsonLimited } = await import('../api/_lib/gateway.js');
  const good = new Response(JSON.stringify({ ok: true }));
  assert.deepEqual(await readJsonLimited(good, 100), { ok: true });
  await assert.rejects(readJsonLimited(new Response(JSON.stringify({ value: 'x'.repeat(100) })), 20), /too large/);
  await assert.rejects(readJsonLimited(new Response('{broken'), 100), /Invalid upstream JSON/);
});


test('configured model IDs are intersected with the live available catalogue', () => {
  const configured = ['other-model', 'blocked-model', 'qwen3.8-27b'];
  assert.deepEqual(selectAvailableModels({ data: [
    { id: 'blocked-model', available: false },
    { id: 'qwen3.8-27b', available: true },
    { id: 'other-model' },
    { id: 'not-allowlisted', available: true }
  ] }, configured), ['other-model', 'qwen3.8-27b']);
});

test('automatic attempts rotate across providers before trying another model', () => {
  const a = { id: 'freellmapi' }; const b = { id: 'omniroute' };
  const attempts = buildProviderAttempts([
    { provider: a, models: ['a1', 'a2', 'a3'] },
    { provider: b, models: ['b1', 'b2'] }
  ], 4);
  assert.deepEqual(attempts.map(item => `${item.provider.id}:${item.model}`), ['freellmapi:a1', 'omniroute:b1', 'freellmapi:a2', 'omniroute:b2']);
});

test('model discovery filters configured models and falls back to the explicit list when catalogue is unreachable', async () => {
  const provider = { base: 'https://gateway.example/v1', key: '', models: ['blocked', 'available'] };
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => new Response(JSON.stringify({ data: [
      { id: 'blocked', available: false },
      { id: 'available', available: true },
      { id: 'not-configured', available: true }
    ] }), { status: 200 });
    assert.deepEqual(await discoverProviderModels(provider), ['available']);
    global.fetch = async () => { throw new TypeError('network down'); };
    assert.deepEqual(await discoverProviderModels(provider), ['blocked', 'available']);
  } finally { global.fetch = originalFetch; }
});

test('discoverProviderStatus distinguishes live catalogue from offline allowlist', async () => {
  const { discoverProviderStatus } = await import('../api/_lib/gateway.js');
  const provider = { base: 'https://gateway.example/v1', key: '', models: ['blocked', 'available'] };
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => new Response(JSON.stringify({ data: [
      { id: 'blocked', available: false },
      { id: 'available', available: true },
      { id: 'not-configured', available: true }
    ] }), { status: 200 });
    const live = await discoverProviderStatus(provider);
    assert.deepEqual(live.models, ['available']);
    assert.equal(live.catalogReachable, true);
    assert.equal(live.usedLiveCatalogue, true);
    assert.equal(live.source, 'live_intersect_allowlist');

    global.fetch = async () => { throw new TypeError('network down'); };
    const offline = await discoverProviderStatus(provider);
    assert.deepEqual(offline.models, ['blocked', 'available']);
    assert.equal(offline.catalogReachable, false);
    assert.equal(offline.usedLiveCatalogue, false);
    assert.equal(offline.source, 'configured_allowlist_offline');
  } finally { global.fetch = originalFetch; }
});

test('provider-wide failure classification treats 401 as terminal; 403 is model-scoped', async () => {
  const { isProviderWideFailure, isRetryableFailure } = await import('../api/_lib/gateway.js');
  assert.equal(isProviderWideFailure('http_401'), true);
  assert.equal(isProviderWideFailure('http_403'), false);
  assert.equal(isProviderWideFailure('http_404'), false);
  assert.equal(isProviderWideFailure('http_429'), false);
  assert.equal(isRetryableFailure('timeout'), true);
  assert.equal(isRetryableFailure('http_429'), true);
  assert.equal(isRetryableFailure('http_403'), false);
});
