import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChatPayload, CHAT_CONTRACT } from '../src/lib/chat-payload.js';
import { validateChatInput } from '../api/_lib/gateway.js';
import { validateRequest } from '../api/_lib/request.js';

const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json() { return this; } });
const accepted = messages => {
  assert.equal(validateChatInput({ messages, mode: 'auto' }).error, undefined);
  const r = res(); assert.equal(validateRequest({ headers: {}, body: { messages, mode: 'auto', providerId: '', model: '' } }, r, 131072), true);
};
const turn = (i, len = 10) => ({ role: i % 2 ? 'assistant' : 'user', content: String(i).padEnd(len, 'x') });

test('short history passes through unchanged and is accepted by the server contract', () => {
  const h = [turn(0), turn(1)];
  const out = buildChatPayload(h, { content: 'next' });
  assert.deepEqual(out.messages.map(m => m.content), [h[0].content, h[1].content, 'next']);
  assert.equal(out.dropped, 0); accepted(out.messages);
});
test('long conversation (200 turns) is windowed to <=60 messages, newest kept, still accepted', () => {
  const h = Array.from({ length: 200 }, (_, i) => turn(i));
  const out = buildChatPayload(h, { content: 'latest question' });
  assert.ok(out.messages.length <= 60); assert.equal(out.messages.at(-1).content, 'latest question');
  assert.equal(out.messages.at(-2).content, h[199].content); assert.equal(out.dropped, 200 - (out.messages.length - 1)); accepted(out.messages);
});
test('a stored 100,000-character assistant reply no longer poisons later sends', () => {
  const h = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a'.repeat(100000) }];
  assert.equal(validateChatInput({ messages: [...h, { role: 'user', content: 'again' }] }).error !== undefined, true, 'raw history is rejected by the server');
  const out = buildChatPayload(h, { content: 'again' });
  assert.equal(out.truncated, 1); assert.ok(out.messages.every(m => m.content.length <= 20000)); accepted(out.messages);
});
test('combined character budget respected; oldest dropped first', () => {
  const h = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'z'.repeat(15000) + i }));
  const out = buildChatPayload(h, { content: 'q' });
  assert.ok(out.messages.reduce((n, m) => n + m.content.length, 0) <= CHAT_CONTRACT.maxTotalChars);
  assert.ok(out.messages.at(-2).content.endsWith('9')); accepted(out.messages);
});
test('multi-byte text is bounded by request bytes, not just characters', () => {
  const h = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'अ'.repeat(9000) }));
  const out = buildChatPayload(h, { content: 'प्रश्न' });
  accepted(out.messages); assert.ok(out.dropped > 0);
});
test('prompt + attachment over the per-message limit fails loudly before sending, nothing truncated silently', () => {
  assert.throws(() => buildChatPayload([], { content: 'hi', attachmentPrompt: 'y'.repeat(30000) }), /20,000 per message.*Nothing was sent/s);
  assert.throws(() => buildChatPayload([], { content: '\u0001'.repeat(20000) }), /too large for one request/);
});
test('attachment text is delivered intact on the latest message when within limits', () => {
  const out = buildChatPayload([turn(0)], { content: 'summarise', attachmentPrompt: '\n--- ATTACHMENT: a.csv ---\n1,2,3' });
  assert.equal(out.messages.at(-1).content, 'summarise\n--- ATTACHMENT: a.csv ---\n1,2,3');
});
test('malformed history entries are ignored, not sent', () => {
  const out = buildChatPayload([null, { role: 'tool', content: 'x' }, { role: 'user', content: 5 }, turn(0)], { content: 'q' });
  assert.equal(out.messages.length, 2);
});
