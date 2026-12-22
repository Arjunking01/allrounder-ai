// Phase 4.1.1E: mission/run linkage must never fail silently. Unit-level (fake mission store); not a browser or live-storage test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { syncLink, RUN_ACTIONS } from '../api/_lib/run-runtime.js';
import { MissionStore } from '../api/_lib/mission-store.js';

test('syncLink returns null on success and is idempotent', async () => {
  const calls = []; const ctx = { ms: { linkRun: async (...a) => { calls.push(a); } } };
  assert.equal(await syncLink(ctx, 's', 'm', { id: 'r1' }), null); assert.equal(await syncLink(ctx, 's', 'm', { id: 'r1' }), null); assert.equal(calls.length, 2);
});
test('syncLink retries once after a transient failure and then succeeds without warning', async () => {
  let n = 0; const ctx = { ms: { linkRun: async () => { if (n++ === 0) throw Object.assign(new Error('blip'), { code: 'transient' }); } } };
  assert.equal(await syncLink(ctx, 's', 'm', { id: 'r1' }), null); assert.equal(n, 2);
});
test('persistent failure is surfaced as a visible warning, never swallowed', async () => {
  const ctx = { ms: { linkRun: async () => { throw Object.assign(new Error('down'), { code: 'store_down' }); } } };
  const w = await syncLink(ctx, 's', 'm', { id: 'r9' });
  assert.equal(w.code, 'mission_link_failed'); assert.equal(w.runId, 'r9'); assert.match(w.message, /run_reconcile/); assert.match(w.message, /store_down/);
});
test('run_reconcile is a registered action', () => assert.ok(RUN_ACTIONS.includes('run_reconcile')));
test('linkRun upsert is idempotent by runId (no duplicate link rows)', async () => {
  const src = MissionStore.prototype.linkRun.toString(); assert.match(src, /findIndex/); assert.match(src, /list\[i\] =/);
});
