import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_REGISTRY, executeTool, createToolRun, appendToolRun } from '../src/lib/tool-engine.js';

test('registry exposes only the four deterministic allowlisted tools', () => {
  assert.deepEqual(TOOL_REGISTRY.map(tool => tool.id), ['text.analyze', 'text.to_bullets', 'json.validate', 'csv.inspect']);
  assert.throws(() => executeTool('system.shell', 'echo unsafe'), /Unknown tool/);
});

test('text analysis returns deterministic counts and Markdown headings', () => {
  const result = executeTool('text.analyze', '# Title\nhello world\n\nsecond line', 123);
  assert.equal(result.status, 'completed');
  assert.equal(result.data.words, 6);
  assert.equal(result.data.lines, 4);
  assert.deepEqual(result.data.headings, ['Title']);
  assert.equal(result.createdAt, 123);
});

test('line-to-bullets trims empty lines and existing bullet markers', () => {
  const result = executeTool('text.to_bullets', ' One\n\n- Two\n• Three ');
  assert.equal(result.text, '- One\n- Two\n- Three');
  assert.equal(result.data.itemCount, 3);
});

test('JSON validator reports shape and rejects malformed JSON', () => {
  assert.deepEqual(executeTool('json.validate', '{"a":1,"b":2}').data, { topLevelType: 'object', itemCount: 2, keys: ['a', 'b'] });
  assert.throws(() => executeTool('json.validate', '{bad}'), /Invalid JSON/);
});

test('CSV inspector handles quoted commas and rejects unclosed quotes', () => {
  const result = executeTool('csv.inspect', 'name,note\nA,"hello, world"\nB,ok');
  assert.equal(result.data.dataRows, 2);
  assert.equal(result.data.preview[0].note, 'hello, world');
  assert.throws(() => executeTool('csv.inspect', 'a,b\n"unclosed,x'), /unclosed quoted/);
});

test('tool run records preserve failures and history is bounded', () => {
  const success = createToolRun('text.analyze', 'one two', 10, 'r1');
  const failure = createToolRun('json.validate', '{bad}', 11, 'r2');
  assert.equal(success.status, 'completed');
  assert.equal(failure.status, 'failed');
  assert.match(failure.error, /Invalid JSON/);
  assert.equal(appendToolRun([success], failure).length, 2);
  assert.equal(appendToolRun(Array.from({ length: 30 }, (_, i) => ({ id: String(i) })), success).length, 20);
});

test('tool inputs are required and bounded', () => {
  assert.throws(() => executeTool('text.analyze', '  '), /Enter some input/);
  assert.throws(() => executeTool('text.analyze', 'x'.repeat(50001)), /too large/);
});

test('CSV preview remains compact for wide input', () => {
  const headers = Array.from({ length: 20 }, (_, i) => `c${i}`).join(',');
  const row = Array.from({ length: 20 }, (_, i) => `v${i}`).join(',');
  const result = executeTool('csv.inspect', `${headers}\n${row}`);
  assert.equal(result.data.headers.length, 20);
  assert.equal(Object.keys(result.data.preview[0]).length, 12);
});
