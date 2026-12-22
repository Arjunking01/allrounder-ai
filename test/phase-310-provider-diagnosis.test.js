// MOCKED FreeLLMAPI. Proves classification, key sanitising, and secret safety — NOT the live tunnel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setSession } from '../api/_lib/auth.js';
import modelsRoute from '../api/models.js';
import { sanitizeKey, classifyCatalogue } from '../api/_lib/provider-diagnosis.js';
const KEY = 'fllm-REALISH-KEY-1234567890';
async function call({ keyEnv = KEY, models = '', reply, query = {} }) {
  const prev = { ...process.env }; process.env.SESSION_SECRET = 'diag-secret'; Object.assign(process.env, { FREELLMAPI_BASE_URL: 'https://wizard-test.trycloudflare.com/v1', FREELLMAPI_API_KEY: keyEnv, FREELLMAPI_MODELS: models });
  const sr = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(sr); const seen = [];
  const orig = global.fetch; global.fetch = async (url, init = {}) => { seen.push({ url: String(url), auth: init.headers?.Authorization, method: init.method || 'GET' }); return reply(String(url), init); };
  const res = { statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader() {} };
  try { await modelsRoute({ method: 'GET', query, headers: { cookie: sr.headers['Set-Cookie'].split(';')[0] } }, res); } finally { global.fetch = orig; process.env = prev; }
  return { p: res.data.providers.find(x => x.id === 'freellmapi'), seen, raw: JSON.stringify(res.data) };
}
const cat = ids => new Response(JSON.stringify({ object: 'list', data: ids.map(id => ({ id })) }), { status: 200 });
const chatOk = () => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 });
test('sanitizeKey: trims, strips quotes and Bearer prefix, rejects inner whitespace; hints never contain the key', () => {
  assert.equal(sanitizeKey(`  "Bearer ${KEY}"\n`).key, KEY); assert.equal(sanitizeKey('abc def').key, ''); assert.equal(sanitizeKey('').hints.configured, false);
  assert.ok(!JSON.stringify(sanitizeKey(KEY).hints).includes('REALISH'));
});
test('a Vercel value with newline/quotes/Bearer is sent CLEAN in the Authorization header', async () => {
  const r = await call({ keyEnv: ` "Bearer ${KEY}"\n`, models: 'm1', reply: () => cat(['m1']) }); assert.equal(r.seen[0].auth, `Bearer ${KEY}`); assert.equal(r.p.diagnosis.class, 'catalogue_ok');
  assert.equal(r.p.diagnosis.keyHints.hadBearerPrefix, true);
});
test('HTTP 401 → auth_rejected, not routed, no stale model fallback, no key in output', async () => {
  const r = await call({ models: 'stale-model', reply: () => new Response('{}', { status: 401 }) }); assert.equal(r.p.diagnosis.class, 'auth_rejected'); assert.deepEqual(r.p.models, []); assert.ok(!r.raw.includes('REALISH')); assert.equal(r.p.inferenceTested, false);
});
test('failure classes: tunnel down (530), unreachable, invalid, empty, allowlist mismatch, 429', async () => {
  assert.equal((await call({ reply: () => new Response('error 1033', { status: 530 }) })).p.diagnosis.class, 'tunnel_or_origin_down');
  assert.equal((await call({ reply: () => { throw new TypeError('fetch failed'); } })).p.diagnosis.class, 'gateway_unreachable');
  assert.equal((await call({ reply: () => new Response('<html>', { status: 200 }) })).p.diagnosis.class, 'invalid_catalogue');
  assert.equal((await call({ reply: () => cat([]) })).p.diagnosis.class, 'empty_catalogue');
  assert.equal((await call({ models: 'not-there', reply: () => cat(['other']) })).p.diagnosis.class, 'allowlist_mismatch');
  assert.equal((await call({ reply: () => new Response('{}', { status: 429 }) })).p.diagnosis.class, 'rate_limited');
});
test('full flow: /models → pick model → real chat probe parsed; catalogue alone stays NOT_TESTED', async () => {
  const route = (u) => u.endsWith('/models') ? cat(['qwen-x']) : chatOk();
  const none = await call({ reply: route }); assert.equal(none.p.diagnosis.inference.status, 'NOT_TESTED'); assert.equal(none.seen.some(s => s.method === 'POST'), false);
  const ok = await call({ reply: route, query: { probe: '1' } }); assert.equal(ok.p.diagnosis.inference.ok, true); assert.equal(ok.p.diagnosis.inference.class, 'inference_ok'); assert.ok(ok.seen.find(s => s.url.endsWith('/chat/completions')).auth.includes(KEY));
  assert.ok(!ok.raw.includes('REALISH'));
});
test('catalogue OK but inference fails → inference_failed / auth_rejected is reported, never "verified"', async () => {
  const r = await call({ query: { probe: '1' }, reply: u => u.endsWith('/models') ? cat(['m']) : new Response('{}', { status: 500 }) }); assert.equal(r.p.diagnosis.inference.ok, false); assert.equal(r.p.diagnosis.inference.class, 'provider_failure');
  const r2 = await call({ query: { probe: '1' }, reply: u => u.endsWith('/models') ? cat(['m']) : new Response('{}', { status: 401 }) }); assert.equal(r2.p.diagnosis.inference.class, 'auth_rejected');
});
test('classifyCatalogue direct', () => assert.equal(classifyCatalogue({ catalogueStatus: 'catalogue_http_401', httpStatus: 401, catalogReachable: true }), 'auth_rejected'));
test('a key that is unusable after cleanup is reported as key_unusable (never silently sent as "no key")', async () => {
  const r = await call({ keyEnv: 'abc def\nghi', reply: () => new Response('{}', { status: 401 }) }); assert.equal(r.p.diagnosis.class, 'key_unusable'); assert.equal(r.seen[0].auth, undefined); assert.ok(!r.raw.includes('abc'));
});
test('same normalised key is used for catalogue AND chat; original env untouched', async () => {
  const orig = process.env.FREELLMAPI_API_KEY; const r = await call({ keyEnv: `"${KEY}"\n`, query: { probe: '1' }, reply: u => u.endsWith('/models') ? cat(['m']) : chatOk() });
  assert.deepEqual([...new Set(r.seen.map(s => s.auth))], [`Bearer ${KEY}`]); assert.equal(process.env.FREELLMAPI_API_KEY, orig);
});
test('base URL: /models and /chat/completions are requested exactly once under /v1 (no duplicated /v1)', async () => {
  const r = await call({ query: { probe: '1' }, reply: u => u.endsWith('/models') ? cat(['m']) : chatOk() });
  assert.deepEqual(r.seen.map(s => s.url), ['https://wizard-test.trycloudflare.com/v1/models', 'https://wizard-test.trycloudflare.com/v1/chat/completions']);
});
import { getTaskStore } from '../api/_lib/task-store.js';
import { listRegistry } from '../api/_lib/model-registry.js';
test('probe=json records json_mode ONLY when a parseable JSON object comes back; plain text records FAIL', async () => {
  const body = txt => new Response(JSON.stringify({ choices: [{ message: { content: txt } }] }), { status: 200 });
  await call({ query: { probe: 'json' }, reply: u => u.endsWith('/models') ? cat(['jm']) : body('{"ok":true,"n":7}') });
  let e = (await listRegistry(getTaskStore().a)).find(x => x.modelId === 'jm'); assert.equal(e.capabilities.json_mode.status, 'PASS'); assert.equal(e.inference.status, 'PASS');
  await call({ query: { probe: 'json' }, reply: u => u.endsWith('/models') ? cat(['tm']) : body('Sure! Here is JSON: ok') });
  e = (await listRegistry(getTaskStore().a)).find(x => x.modelId === 'tm'); assert.equal(e.capabilities.json_mode.status, 'FAIL'); assert.equal(e.inference.status, 'PASS'); // text worked, JSON mode did not: capabilities are separate
});
