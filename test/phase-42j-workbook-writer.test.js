// Phase 4.2j: dependency-free workbook WRITER replacing the vulnerable xlsx package (export only).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { inflateRawSync, crc32 as zcrc } from 'node:zlib';
import { join } from 'node:path';
import { buildWorkbookBytes, sheetXml, zipBytes, cleanXmlText, validateSheetName, columnLetters, crc32, MAX_CELL_CHARS, MAX_ROWS } from '../src/lib/workbook-writer.js';
import { WORKBOOK_READING, WORKBOOK_PARSER } from '../src/lib/security-flags.js';

// Independent minimal ZIP reader (test-only) so the writer is not graded by itself.
function readZip(buf) {
  const b = Buffer.from(buf); let eocd = b.length - 22; assert.equal(b.readUInt32LE(eocd), 0x06054b50);
  const n = b.readUInt16LE(eocd + 10); let c = b.readUInt32LE(eocd + 16); const out = {};
  for (let i = 0; i < n; i++) {
    assert.equal(b.readUInt32LE(c), 0x02014b50);
    const method = b.readUInt16LE(c + 10), crc = b.readUInt32LE(c + 16), cs = b.readUInt32LE(c + 20), us = b.readUInt32LE(c + 24);
    const nl = b.readUInt16LE(c + 28), el = b.readUInt16LE(c + 30), cl = b.readUInt16LE(c + 32), off = b.readUInt32LE(c + 42);
    const name = b.toString('utf8', c + 46, c + 46 + nl);
    const lnl = b.readUInt16LE(off + 26), lel = b.readUInt16LE(off + 28), start = off + 30 + lnl + lel;
    const raw = b.subarray(start, start + cs); const data = method === 8 ? inflateRawSync(raw) : raw;
    assert.equal(data.length, us, `size ${name}`); assert.equal(zcrc(data) >>> 0, crc, `crc ${name}`);
    out[name] = data.toString('utf8'); c += 46 + nl + el + cl;
  }
  return out;
}
const SHEETS = [{ name: 'Workspaces', rows: [{ WorkspaceID: 'general', Name: 'General' }] }, { name: 'Chats', rows: [] }, { name: 'Messages', rows: [{ MessageID: 'm1', Content: '=HYPERLINK("http://x","y")' }] }];

test('writer produces a valid package: entries, CRCs, content types, workbook sheets in order', async () => {
  const z = readZip(await buildWorkbookBytes(SHEETS));
  assert.deepEqual(Object.keys(z), ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml']);
  assert.match(z['xl/workbook.xml'], /<sheet name="Workspaces" sheetId="1" r:id="rId1"\/><sheet name="Chats" sheetId="2" r:id="rId2"\/><sheet name="Messages" sheetId="3" r:id="rId3"\/>/);
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926); // standard CRC-32 check value
});
test('output is deterministic and works with and without compression (STORE fallback)', async () => {
  const a = await buildWorkbookBytes(SHEETS), b = await buildWorkbookBytes(SHEETS);
  assert.equal(Buffer.compare(Buffer.from(a), Buffer.from(b)), 0);
  const stored = await buildWorkbookBytes(SHEETS, { deflateRaw: async () => null });
  assert.deepEqual(readZip(stored), readZip(a));
});
test('formula-looking text is written as an inline string, never as a formula', async () => {
  const z = readZip(await buildWorkbookBytes([{ name: 'M', rows: [{ A: '=1+1', B: '+cmd|x', C: '-2+3', D: '@SUM(1)' }] }]));
  const x = z['xl/worksheets/sheet1.xml']; assert.ok(!/<f[ >]/.test(x) && !/t="str"/.test(x));
  assert.equal((x.match(/t="inlineStr"/g) || []).length, 8); // 4 headers + 4 values
  assert.ok(x.includes('>=1+1</t>'));
});
test('XML escaping, illegal-character removal, lone surrogates, 32,767-char cap without splitting a pair', async () => {
  assert.equal(cleanXmlText('a\u0000b\u0008c\u000bd\ufffe\uffff\ud800e\udc00f😀'), 'abcdef😀');
  const x = sheetXml([{ K: '<&>"\'' }]); assert.ok(x.includes('&lt;&amp;&gt;&quot;&apos;'));
  const capped = sheetXml([{ K: 'x'.repeat(MAX_CELL_CHARS - 1) + '😀' }]); assert.ok(!/\ud83d<\/t>/.test(capped));
  const len = capped.match(/<t xml:space="preserve">([^<]*)<\/t><\/is><\/c><\/row>/)[1].length; assert.ok(len <= MAX_CELL_CHARS);
  assert.ok(sheetXml([{ K: 'Q'.repeat(50000) }]).match(/Q+/)[0].length === MAX_CELL_CHARS);
});
test('header union in first-seen order, sparse rows, numbers/booleans typed, empty sheet valid', () => {
  const x = sheetXml([{ A: 'a1' }, { B: 2, A: 'a2' }, { C: true }]);
  assert.match(x, /<dimension ref="A1:C4"\/>/); assert.ok(x.includes('<c r="B3"><v>2</v></c>')); assert.ok(x.includes('<c r="C4" t="b"><v>1</v></c>'));
  assert.ok(!x.includes('r="C2"') && !x.includes('r="B2"')); // missing cells are omitted, not blank strings
  assert.equal(sheetXml([]).includes('<sheetData/>'), true);
  assert.equal(columnLetters(0), 'A'); assert.equal(columnLetters(25), 'Z'); assert.equal(columnLetters(26), 'AA'); assert.equal(columnLetters(16383), 'XFD');
});
test('Excel limits fail loudly instead of producing a corrupt file', async () => {
  for (const bad of ['', 'x'.repeat(32), 'a/b', 'a\\b', 'a?b', 'a*b', 'a[b', 'a]b', 'a:b', "'a", "a'"]) assert.throws(() => validateSheetName(bad), /Invalid sheet name/, bad);
  await assert.rejects(buildWorkbookBytes([{ name: 'A', rows: [] }, { name: 'a', rows: [] }]), /unique/);
  await assert.rejects(buildWorkbookBytes([]), /at least one sheet/);
  assert.throws(() => sheetXml([Object.fromEntries(Array.from({ length: 16385 }, (_, i) => ['c' + i, 1]))]), /columns/);
  assert.ok(MAX_ROWS === 1048576);
});
test('zip writer rejects nothing silently: entry count and EOCD offsets are self-consistent', async () => {
  const z = await zipBytes([{ name: 'a.txt', data: 'hello' }, { name: 'b.txt', data: 'x'.repeat(5000) }]);
  assert.deepEqual(readZip(z), { 'a.txt': 'hello', 'b.txt': 'x'.repeat(5000) });
});
test('4.2j supply-chain invariants: xlsx absent from manifests, source and bundle inputs; reading still disabled and parser-less', () => {
  const root = new URL('..', import.meta.url).pathname;
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')), lock = readFileSync(join(root, 'package-lock.json'), 'utf8');
  assert.equal(pkg.dependencies.xlsx, undefined); assert.ok(!/"node_modules\/(xlsx|ssf|cfb|frac|wmf|word|codepage|adler-32|crc-32)"/.test(lock));
  const walk = d => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  for (const f of walk(join(root, 'src')).filter(f => /\.(jsx?|mjs)$/.test(f))) assert.ok(!/from\s+['"]xlsx['"]|require\(['"]xlsx['"]\)|import\(['"]xlsx['"]\)/.test(readFileSync(f, 'utf8')), f);
  for (const f of walk(join(root, 'api')).filter(f => /\.(jsx?|mjs)$/.test(f))) assert.ok(!/['"]xlsx['"]/.test(readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '')) || /ext === 'xlsx'|ext === 'xlsx'/.test(readFileSync(f, 'utf8')), f);
  const w = readFileSync(join(root, 'src/lib/workbook-writer.js'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.ok(!/inflate|DecompressionStream|DOMParser|parseXml|\bread\w*\(/i.test(w.replace(/readFile/g, '')), 'writer must contain no reader/parser');
  assert.equal(WORKBOOK_READING.enabled, false); assert.equal(WORKBOOK_PARSER, null);
});
