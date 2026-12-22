import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildChatPayload } from '../src/lib/chat-payload.js';
import { validateChatInput } from '../api/_lib/gateway.js';
import { WORKBOOK_READING } from '../src/lib/security-flags.js';

test('shortened old reply never contains a lone surrogate (emoji safe)', () => {
  const emoji = '😀'.repeat(15000); // 30,000 UTF-16 units
  const out = buildChatPayload([{ role: 'assistant', content: emoji }], { content: 'q' });
  const text = out.messages[0].content;
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text));
  assert.equal(out.truncated, 1);
  assert.equal(validateChatInput({ messages: out.messages }).error, undefined);
});
test('latest prompt is never silently shortened; ordering preserved; roles valid', () => {
  const h = Array.from({ length: 100 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` }));
  const out = buildChatPayload(h, { content: 'LATEST', attachmentPrompt: '\nATTACH' });
  assert.equal(out.messages.at(-1).content, 'LATEST\nATTACH');
  assert.ok(out.messages.length <= 60 && out.dropped > 0);
  const idx = out.messages.slice(0, -1).map(m => Number(m.content.slice(1)));
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b));
});
test('oversize latest request fails loudly instead of truncating', () => {
  assert.throws(() => buildChatPayload([], { content: 'x'.repeat(20001) }), /Nothing was sent/);
});
test('multibyte-heavy latest prompt cannot exceed serialized byte limit', () => {
  assert.throws(() => buildChatPayload([], { content: '漢'.repeat(19000) }, { maxMessages: 60, maxMessageChars: 20000, maxTotalChars: 60000, maxBodyBytes: 20000 }), /too large/);
});
test('workbook reading is disabled and every read call site is gated', () => {
  assert.equal(WORKBOOK_READING.enabled, false);
  const src = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
  assert.equal((src.match(/WORKBOOK_PARSER\.read\(/g) || []).length, 1);
  assert.ok(!/XLSX\./.test(src) && !/from 'xlsx'/.test(src), 'main.jsx must not reference the removed xlsx package');
  assert.match(src, /importWorkbook\(file\)\{try\{if\(!WORKBOOK_READING\.enabled\|\|!WORKBOOK_PARSER\)/);
  assert.ok(!/readLocalSpreadsheetFile\(file, XLSX\)/.test(src));
  assert.ok(!/readChatAttachment\(file,XLSX\)/.test(src));
});
test('vulnerable xlsx is not a dependency and no workbook parser is installed (4.2j)', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dependencies.xlsx, undefined); assert.equal(pkg.devDependencies?.xlsx, undefined);
  const { WORKBOOK_PARSER } = await import('../src/lib/security-flags.js'); assert.equal(WORKBOOK_PARSER, null);
});
