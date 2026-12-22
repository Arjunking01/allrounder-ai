import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentContextTotal, buildAttachmentPrompt, readChatAttachment, ATTACHMENT_LIMITS } from '../src/lib/attachments.js';

function file(name, text, type = 'text/plain') {
  const bytes = new TextEncoder().encode(text);
  return { name, type, size: bytes.byteLength, arrayBuffer: async () => bytes.buffer };
}

test('reads supported UTF-8 text and strips a BOM', async () => {
  const result = await readChatAttachment(file('notes.md', '\uFEFFhello'));
  assert.equal(result.text, 'hello');
  assert.equal(result.extension, 'md');
});

test('rejects unsupported, mismatched, binary and oversized attachments', async () => {
  await assert.rejects(readChatAttachment(file('secret.pdf', 'x')), /Unsupported file/);
  await assert.rejects(readChatAttachment(file('notes.csv', 'x', 'application/json')), /do not match/);
  await assert.rejects(readChatAttachment(file('code.js', '\0x')), /binary data/);
  const huge = { name: 'huge.txt', type: 'text/plain', size: ATTACHMENT_LIMITS.maxTextBytes + 1, arrayBuffer: async () => new ArrayBuffer(0) };
  await assert.rejects(readChatAttachment(huge), /5 MB/);
});

test('builds bounded, clearly untrusted attachment context', () => {
  const items = [{ name: 'a.txt', text: 'abc' }, { name: 'b.txt', text: 'defgh' }];
  const prompt = buildAttachmentPrompt(items, 5);
  assert.match(prompt, /untrusted reference data/);
  assert.match(prompt, /abc/);
  assert.equal(attachmentContextTotal(items), 8);
  assert.ok(prompt.length < 300);
});
