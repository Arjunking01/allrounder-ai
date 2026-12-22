import test from 'node:test';
import assert from 'node:assert/strict';
import { readText, readJson, readCsv, readDocument, parseCsv, supportMatrix } from '../api/_lib/document-handlers.js';
const B = s => Buffer.from(s);
test('text/markdown: headings, bounds, references; binary/empty/oversize/invalid UTF-8 rejected', () => {
  const r = readText(B('# Title\nbody\n## Sub\n'), { source: 'a.md' }); assert.equal(r.ok, true); assert.deepEqual(r.headings.map(h => h.text), ['Title', 'Sub']); assert.equal(r.references[0].source, 'a.md'); assert.equal(readText(B('x'.repeat(30000))).truncated, true);
  assert.equal(readText(Buffer.from([65, 0, 66])).error.code, 'binary_content'); assert.equal(readText(Buffer.alloc(0)).error.code, 'empty'); assert.equal(readText(Buffer.alloc(3 * 1024 * 1024, 65)).error.code, 'too_large'); assert.equal(readText(Buffer.from([0xff, 0xfe, 0x41])).error.code, 'invalid_utf8'); assert.equal(readText('str').error.code, 'not_a_buffer');
});
test('json: shape only, malformed and too-deep rejected', () => {
  const r = readJson(B('{"a":[{"b":1}],"c":"x"}')); assert.equal(r.ok, true); assert.equal(r.shape.children.a.type, 'array'); assert.equal(readJson(B('{bad')).error.code, 'invalid_json'); assert.equal(readJson(B('['.repeat(25) + ']'.repeat(25))).error.code, 'too_deep'); assert.equal(readJson(B('\uFEFF{"a":1}')).ok, true);
});
test('csv: quotes, embedded newline, ragged rows, formula-like cells flagged (not evaluated), limits, unterminated quote', () => {
  const r = readCsv(B('name,note\r\n"A, B","line1\nline2"\nC,"say ""hi"""\nD\n'), { source: 'x.csv' }); assert.equal(r.ok, true); assert.equal(r.rowCount, 3); assert.deepEqual(r.sample[0], ['A, B', 'line1\nline2']); assert.equal(r.sample[1][1], 'say "hi"'); assert.deepEqual(r.raggedRows, [{ row: 4, columns: 1 }]);
  assert.equal(readCsv(B('a,b\n=CMD(),2\n')).formulaLikeCells.length, 1); assert.equal(readCsv(B('a\n"oops')).error.code, 'unterminated_quote'); assert.equal(readCsv(B('a\n'.repeat(5100))).error.code, 'too_many_rows'); assert.equal(readCsv(B(Array(250).fill('c').join(',') + '\n1')).error.code, 'too_many_columns'); assert.equal(parseCsv('').rows.length, 0);
});
test('dispatch + honesty: unsupported types are explicit; XLSX stays disabled; pdf/docx/images not claimed', () => {
  assert.equal(readDocument('a.csv', B('a\n1')).ok, true); assert.equal(readDocument('a.pdf', B('%PDF')).error.code, 'use_async'); assert.equal(readDocument('a.xlsx', B('PK')).error.code, 'xlsx_disabled'); const m = supportMatrix(); assert.match(m.pdf, /^IMPLEMENTED_TESTED/); // 3.9L: intended change, PDF now implemented; XLSX stays disabled
 assert.match(m.xlsx, /DISABLED/); assert.equal(readDocument('renamed.json', B('not json')).ok, false);
});
