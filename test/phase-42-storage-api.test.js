// /api/missions storage actions: owner-only status/export/import-preview/apply/rollback. In-memory store (no live service).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { TaskStore, MemoryAdapter, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { setSession } from '../api/_lib/auth.js';
import missionsRoute from '../api/missions.js';
const login = () => { const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r); return r.headers['Set-Cookie'].split(';')[0]; };
async function call(method, body, query, cookie) { const res = { statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader() {} }; await missionsRoute(Object.assign(new EventEmitter(), { method, body, query, headers: cookie === null ? {} : { cookie } }), res); return res; }
test('storage API: auth required; status is honest (local_only for memory) and leaks no configuration', async () => {
  process.env.SESSION_SECRET = 'storage-api-secret'; process.env.TURSO_AUTH_TOKEN = 'must-not-appear-in-output'; setTaskStoreForTests(new TaskStore(new MemoryAdapter())); const ck = login();
  assert.equal((await call('GET', undefined, { storage: '1' }, null)).statusCode, 401); assert.equal((await call('POST', { action: 'storage_import_apply' }, {}, null)).statusCode, 401);
  const s = await call('GET', undefined, { storage: '1' }, ck); assert.equal(s.statusCode, 200); assert.equal(s.data.storage.status, 'local_only'); assert.equal(s.data.storage.capabilities.durable, false); assert.equal(s.data.storage.verifiedLive, false); assert.ok(!JSON.stringify(s.data).includes('must-not-appear-in-output'));
  delete process.env.TURSO_AUTH_TOKEN;
});
test('storage API: export -> preview -> confirmed apply -> rollback; ownership and confirmation enforced', async () => {
  setTaskStoreForTests(new TaskStore(new MemoryAdapter())); const a = login(); const b = login();
  const m = await call('POST', { action: 'create', mission: { title: 'Backup me', steps: ['x'] } }, {}, a); assert.equal(m.statusCode, 201); await call('POST', { action: 'create', mission: { title: 'Other owner' } }, {}, b);
  const bundle = (await call('GET', undefined, { storage_export: '1' }, a)).data; assert.equal(bundle.schema, 'allrounder.metadata-export'); assert.equal(bundle.count, 1); assert.ok(!JSON.stringify(bundle).includes('Other owner'));
  setTaskStoreForTests(new TaskStore(new MemoryAdapter())); // empty target ("fresh deployment")
  assert.equal((await call('POST', { action: 'storage_import_preview', bundle }, {}, b)).data.preview.ok, false, 'other owner cannot import it');
  const pv = await call('POST', { action: 'storage_import_preview', bundle }, {}, a); assert.equal(pv.data.preview.ok, true); assert.equal(pv.data.preview.wouldWrite, 1); assert.equal((await call('GET', undefined, {}, a)).data.missions.length, 0, 'preview wrote nothing');
  assert.equal((await call('POST', { action: 'storage_import_apply', bundle }, {}, a)).statusCode, 400, 'needs confirm');
  assert.equal((await call('POST', { action: 'storage_import_apply', bundle: { ...bundle, sha256: '0'.repeat(64) }, confirm: true }, {}, a)).statusCode, 400, 'tampered bundle rejected');
  const ap = await call('POST', { action: 'storage_import_apply', bundle, confirm: true }, {}, a); assert.equal(ap.statusCode, 200); assert.equal(ap.data.result.status, 'imported'); assert.equal((await call('GET', undefined, {}, a)).data.missions[0].title, 'Backup me');
  assert.equal((await call('POST', { action: 'storage_import_rollback', journalId: ap.data.result.journalId }, {}, a)).statusCode, 400, 'rollback needs confirm');
  assert.equal((await call('POST', { action: 'storage_import_rollback', journalId: ap.data.result.journalId, confirm: true }, {}, b)).statusCode, 404, 'other owner cannot roll back');
  const rb = await call('POST', { action: 'storage_import_rollback', journalId: ap.data.result.journalId, confirm: true }, {}, a); assert.equal(rb.data.result.status, 'rolled_back'); assert.equal((await call('GET', undefined, {}, a)).data.missions.length, 0);
});
