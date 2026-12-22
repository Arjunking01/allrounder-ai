import test from 'node:test';
import assert from 'node:assert/strict';
import { readLocalTextFile } from '../src/lib/local-files.js';

function fakeFile(name, content, type = 'text/plain') {
  const blob = new Blob([content], { type });
  Object.defineProperty(blob, 'name', { value: name });
  return blob;
}

test('local reader accepts bounded UTF-8 text and removes a BOM', async () => {
  const result = await readLocalTextFile(fakeFile('notes.md', '\uFEFF# Notes\nHello', 'text/markdown'));
  assert.equal(result.text, '# Notes\nHello');
  assert.equal(result.extension, 'md');
  assert.equal(result.bytes > 0, true);
});

test('local reader accepts JSON and CSV text files', async () => {
  assert.equal((await readLocalTextFile(fakeFile('data.json', '{"ok":true}', 'application/json'))).text, '{"ok":true}');
  assert.equal((await readLocalTextFile(fakeFile('data.csv', 'a,b\n1,2', 'text/csv'))).extension, 'csv');
});

test('local reader rejects unsupported extensions and MIME types', async () => {
  await assert.rejects(readLocalTextFile(fakeFile('image.png', 'not an image', 'image/png')), /Supported local text files/);
  await assert.rejects(readLocalTextFile(fakeFile('notes.txt', 'content', 'application/octet-stream')), /extension and MIME type do not match/);
  await assert.rejects(readLocalTextFile(fakeFile('notes.txt', '{\"ok\":true}', 'application/json')), /extension and MIME type do not match/);
});

test('local reader rejects empty, oversized and binary files', async () => {
  await assert.rejects(readLocalTextFile(fakeFile('empty.txt', '')), /empty or unreadable/);
  await assert.rejects(readLocalTextFile(fakeFile('large.txt', 'x'.repeat(50001))), /too large/);
  await assert.rejects(readLocalTextFile(fakeFile('binary.txt', 'abc\0def')), /Binary content/);
});

test('local reader rejects invalid UTF-8', async () => {
  const blob = new Blob([new Uint8Array([0xff, 0xfe, 0xfd])], { type: 'text/plain' });
  Object.defineProperty(blob, 'name', { value: 'bad.txt' });
  await assert.rejects(readLocalTextFile(blob), /valid UTF-8/);
});
