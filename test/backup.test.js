import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeChats, mergeRecordsById } from '../src/lib/backup.js';

test('backup import deduplicates records by stable IDs and bounds history', () => {
  const merged = mergeRecordsById([{ id: 'a' }, { id: 'b' }], [{ id: 'b', changed: true }, { id: 'c' }], 3);
  assert.deepEqual(merged.map(item => item.id), ['a', 'b', 'c']);
  assert.equal(merged[1].changed, undefined);
});

test('chat backup import merges nested messages idempotently', () => {
  const oldChat = { id: 'chat-1', title: 'Original', updatedAt: 10, messages: [{ id: 'm1', content: 'one' }] };
  const imported = { id: 'chat-1', title: 'Imported', updatedAt: 20, messages: [{ id: 'm1', content: 'duplicate' }, { id: 'm2', content: 'two' }] };
  const once = mergeChats([oldChat], [imported]);
  const twice = mergeChats(once, [imported]);
  assert.equal(twice.length, 1);
  assert.equal(twice[0].title, 'Original');
  assert.deepEqual(twice[0].messages.map(message => message.id), ['m1', 'm2']);
  assert.equal(twice[0].updatedAt, 20);
});

test('attachment context restoration is bounded to 60,000 characters', async () => {
  const { sanitizeAttachmentContext } = await import('../src/lib/backup.js');
  const safe = sanitizeAttachmentContext([{ name: 'a.txt', text: 'a'.repeat(45000) }, { name: 'b.txt', text: 'b'.repeat(45000) }]);
  assert.equal(safe.reduce((sum, item) => sum + item.text.length, 0), 60000);
  assert.equal(safe.length, 2);
});
