import test from 'node:test';
import assert from 'node:assert/strict';
import { storageBadge, missionApi } from '../src/lib/mission-client.js';
test('storage badge: honest wording, never claims live verification, tolerates missing data', () => {
  assert.equal(storageBadge(null).tone, 'warn');
  const b = storageBadge({ status: 'local_only', label: 'Local-only (lost on restart).', capabilities: { adapter: 'memory', usedByApplication: true, durable: false, sharedAcrossInstances: 'process', atomicCompareAndSet: true, recovery: false }, verifiedLive: false });
  assert.equal(b.tone, 'warn'); assert.match(b.lines.join('\n'), /Durable: no/); assert.match(b.lines.join('\n'), /this process only/); assert.match(b.lines.join('\n'), /Not a live-service certification/);
  const f = storageBadge({ status: 'failed', label: 'Failed', capabilities: { adapter: 'turso-libsql', usedByApplication: true, durable: true, sharedAcrossInstances: 'global' }, health: { reachable: false, failureClass: 'storage_quota_exhausted' } }); assert.equal(f.tone, 'bad'); assert.match(f.lines.join('\n'), /quota_exhausted/); assert.equal(storageBadge({ status: 'durable_shared', capabilities: {} }).tone, 'ok');
});
test('client calls the storage endpoints with same-origin credentials and confirm flags only when passed', async () => {
  const seen = []; const api = missionApi(async (u, i) => { seen.push([u, i]); return { ok: true, json: async () => ({}) }; });
  await api.storageStatus(); await api.storageExport(); await api.storageAct({ action: 'storage_import_apply', confirm: true });
  assert.equal(seen[0][0], '/api/missions?storage=1'); assert.equal(seen[1][0], '/api/missions?storage_export=1'); assert.equal(seen[2][1].method, 'POST'); assert.equal(seen[2][1].credentials, 'same-origin');
});
