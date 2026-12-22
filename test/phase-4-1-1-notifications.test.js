// Phase 4.1.1D: notification truthfulness at the server layer (memory adapter; not a push/Android test).
import test from 'node:test';
import assert from 'node:assert/strict';
import { NotificationStore } from '../api/_lib/notifications.js';
import { MemoryAdapter } from '../api/_lib/task-store.js';

// Run-lifecycle notification truthfulness (completed only after apply, no false completion) is covered end to end by qa/real/qa-fullstack.py against the real orchestrator.
test('store: dedupe, history, unread count, mark-read, ownership isolation', async () => {
  let t = 1000; const ns = new NotificationStore(new MemoryAdapter(), { now: () => t++, env: {} });
  const a = await ns.emit('alice', { event: 'ready_for_approval', missionId: 'm1', runId: 'r1', ref: 'approval:5', title: 'T' }); assert.equal(a.duplicate, false); assert.match(a.notification.body, /^Arjun sir, your task "T" is ready for your approval/);
  assert.equal((await ns.emit('alice', { event: 'ready_for_approval', missionId: 'm1', runId: 'r1', ref: 'approval:5', title: 'T' })).duplicate, true, 'same event+ref is not duplicated');
  assert.equal((await ns.emit('alice', { event: 'ready_for_approval', missionId: 'm1', runId: 'r1', ref: 'approval:9', title: 'T' })).duplicate, false, 'a later real approval wait is a new notice');
  await ns.emit('bob', { event: 'failed', missionId: 'm2', runId: 'r2', ref: 'failed', title: 'B' });
  const la = await ns.list('alice'); assert.equal(la.notifications.length, 2); assert.ok(la.notifications.every(n => n.missionId === 'm1')); assert.equal((await ns.list('bob')).notifications.length, 1);
  const id = la.notifications[0].id; await ns.ack('bob', [id]); assert.equal((await ns.list('alice', { unreadOnly: true })).notifications.length, 2, "bob cannot mark alice's notice read");
  await ns.ack('alice', [id]); assert.equal((await ns.list('alice', { unreadOnly: true })).notifications.length, 1); assert.ok((await ns.list('alice')).notifications.find(n => n.id === id).readAt);
});
