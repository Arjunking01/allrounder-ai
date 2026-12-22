// 3.9L: PDF / DOCX / image / source handlers. Fixtures are generated in-test (MOCKED content, real parsers). Adversarial cases included.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDocument, readDocumentAsync, readPdf, readDocx, readImage, readSource, supportMatrix } from '../api/_lib/document-handlers.js';
import { makeZip } from './zip-fixture.js';
const B = x => Buffer.from(x);
function makePdf(lines) { const stream = `BT /F1 12 Tf 72 720 Td ${lines.map((l, i) => `${i ? '0 -16 Td ' : ''}(${l}) Tj`).join(' ')} ET`; const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']; let out = '%PDF-1.4\n'; const offs = []; objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; }); const x = out.length; out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`; return B(out); }
const docx = (body, extra = []) => makeZip([{ name: '[Content_Types].xml', data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>' }, { name: 'word/document.xml', data: `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body}</w:body></w:document>` }, ...extra]);
const png = (w, h) => { const b = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };

test('PDF: text layer extracted with page references; scripts/eval not enabled; not-a-PDF and garbage are refused without throwing', async () => {
  const r = await readPdf(makePdf(['Hello ALLROUNDER', 'Second line']), { source: 'a.pdf' }); assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.pageCount, 1); assert.equal(r.hasTextLayer, true); assert.match(r.content, /Hello ALLROUNDER/); assert.match(r.content, /Second line/); assert.equal(r.references[0].pages, '1-1');
  assert.equal((await readPdf(B('PK\u0003\u0004 not a pdf'))).error.code, 'not_a_pdf'); assert.equal((await readPdf(B('%PDF-1.4\n garbage garbage'))).error.code, 'unreadable_pdf'); assert.equal((await readPdf(Buffer.alloc(0))).error.code, 'empty'); assert.equal((await readPdf(Buffer.alloc(16 * 1024 * 1024, 1))).error.code, 'too_large');
  const sec = await readPdf(makePdf(['key sk-' + 'a'.repeat(40)])); assert.equal(sec.containsCredentialLikeContent, true); assert.ok(!sec.content.includes('a'.repeat(40))); // secrets redacted in the preview
  assert.equal((await readDocumentAsync('x.pdf', makePdf(['hi']))).ok, true);
});
test('DOCX: paragraphs/tables/entities extracted; macros, DOCTYPE, wrong content and bombs are rejected; secrets redacted', () => {
  const r = readDocx(docx('<w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Line </w:t></w:r><w:r><w:t>two</w:t></w:r></w:p><w:tbl></w:tbl>')); assert.equal(r.ok, true); assert.equal(r.content, 'Hello & welcome\nLine two'); assert.equal(r.paragraphCount, 2); assert.equal(r.tables, 1); assert.equal(r.macros, false);
  assert.equal(readDocx(docx('<w:p/>', [{ name: 'word/vbaProject.bin', data: 'x' }])).error.code, 'macros_rejected'); assert.equal(readDocx(B('PK\u0003\u0004' + 'x'.repeat(40))).ok, false);
  assert.equal(readDocx(makeZip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'word/document.xml', data: '<!DOCTYPE x [<!ENTITY a "b">]><w:document/>' }])).error.code, 'doctype_rejected');
  assert.equal(readDocx(B('just text, not a zip')).error.code, 'not_a_docx'); assert.equal(readDocx(makeZip([{ name: 'a.txt', data: 'x' }])).error.code, 'not_a_docx');
  assert.equal(readDocx(makeZip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'word/document.xml', data: '<w:p/>', uncomp: 4_000_000_000 }])).ok, false); // lying size / bomb
  assert.equal(readDocx(makeZip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: '../../evil', data: 'x' }, { name: 'word/document.xml', data: '<w:p/>' }])).error.code, 'unsafe_entries'); // traversal
  const sec = readDocx(docx('<w:p><w:r><w:t>sk-' + 'a'.repeat(40) + '</w:t></w:r></w:p>')); assert.equal(sec.containsCredentialLikeContent, true); assert.ok(!sec.content.includes('a'.repeat(40)));
});
test('images: real format from bytes + dimensions; extension mismatch flagged; SVG/garbage/huge refused; OCR reported NOT_IMPLEMENTED', () => {
  const r = readImage(png(640, 480), { declaredExt: 'png' }); assert.equal(r.format, 'png'); assert.equal(r.width, 640); assert.equal(r.extensionMatchesContent, true); assert.equal(r.ocr.status, 'NOT_IMPLEMENTED');
  assert.equal(readImage(png(10, 10), { declaredExt: 'jpg' }).extensionMatchesContent, false); assert.equal(readImage(png(20000, 20000)).error.code, 'too_many_pixels'); assert.equal(readImage(B('<svg onload="alert(1)" xmlns="http://www.w3.org/2000/svg"></svg>   ')).error.code, 'svg_not_handled'); assert.equal(readImage(B('x'.repeat(100))).error.code, 'unrecognised_image');
  const gif = Buffer.alloc(30); gif.write('GIF89a'); gif.writeUInt16LE(32, 6); gif.writeUInt16LE(16, 8); assert.deepEqual([readImage(gif).width, readImage(gif).height], [32, 16]);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 20, 0, 30, 1, 1, 0x11, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); const j = readImage(jpg, { declaredExt: 'jpeg' }); assert.equal(j.ok, true, JSON.stringify(j)); assert.deepEqual([j.width, j.height], [30, 20]);
  const wp = Buffer.alloc(40); wp.write('RIFF', 0); wp.write('WEBP', 8); wp.write('VP8X', 12); wp.writeUIntLE(99, 24, 3); wp.writeUIntLE(49, 27, 3); assert.deepEqual([readImage(wp).width, readImage(wp).height], [100, 50]);
  assert.equal(readDocument('p.png', png(2, 3)).height, 3);
});
test('source code: structure extracted for JS/TS/JSX/TSX/Python/HTML/CSS; secrets redacted; dynamic code flagged; never executed', () => {
  const js = readDocument('a.js', B("imp" + "ort x from 'lodash';\nconst y = require('fs');\nexport function go() {}\nclass K {}\neval('1');\nconst t = 'sk-" + 'b'.repeat(40) + "';")); assert.deepEqual(js.imports, ['lodash', 'fs']); assert.ok(js.exports.includes('go')); assert.ok(js.declarations.includes('K')); assert.equal(js.dynamicCodeUse, true); assert.equal(js.executed, false); assert.equal(js.containsCredentialLikeContent, true); assert.ok(!js.content.includes('b'.repeat(40)));
  for (const n of ['a.ts', 'a.jsx', 'a.tsx', 'a.mjs']) assert.equal(readDocument(n, B('export const a = 1;')).ok, true);
  const py = readDocument('a.py', B('import os\nfrom a.b import c\nclass A:\n  def f(self): pass\nos.system("x")')); assert.deepEqual(py.imports.sort(), ['a.b', 'os']); assert.deepEqual(py.declarations, ['A', 'f']); assert.equal(py.dynamicCodeUse, true);
  const h = readDocument('a.html', B('<title>T</title><script src="https://cdn.x/y.js"></script><a onclick="x()" href="https://e.com">')); assert.equal(h.title, 'T'); assert.equal(h.scriptTags, 1); assert.equal(h.inlineEventHandlers, 1); assert.match(h.note, /never run/); assert.equal(readDocument('a.css', B('a{}b{}@import "x";')).ruleCount, 2);
  assert.equal(readDocument('a.js', Buffer.from([0, 1, 2, 3])).error.code, 'binary_content');
});
test('routing: zip/xlsx never go through this reader; unknown types explicit; matrix is honest about OCR and XLSX', () => {
  assert.equal(readDocument('a.zip', B('PK')).error.code, 'use_zip_inspector'); assert.equal(readDocument('a.xlsx', B('PK')).error.code, 'xlsx_disabled'); assert.equal(readDocument('a.exe', B('MZ')).error.code, 'unsupported_type'); const m = supportMatrix(); assert.match(m.ocr, /NOT_IMPLEMENTED/); assert.match(m.xlsx, /DISABLED/);
});

function pdfN(n, extra = '') { let out = '%PDF-1.4\n'; const offs = []; const objs = ['<< /Type /Catalog /Pages 2 0 R ' + extra + '>>', `<< /Type /Pages /Kids [${Array.from({ length: n }, (_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${n} >>`]; for (let i = 0; i < n; i++) { objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`); const st = `BT /F1 12 Tf 10 100 Td (page ${i + 1}) Tj ET`; objs.push(`<< /Length ${st.length} >>\nstream\n${st}\nendstream`); } objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; }); const x = out.length; out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`; return B(out); }
test('PDF hostile/malformed inputs (3.9L.1): page cap, truncation, zero pages, self-referencing catalog, active content flagged and NOT executed', async () => {
  const big = await readPdf(pdfN(80)); assert.equal(big.ok, true); assert.equal(big.pageCount, 80); assert.equal(big.pagesRead, 60); assert.equal(big.truncated, true);
  const g = pdfN(3); assert.equal((await readPdf(g.subarray(0, g.length - 120))).ok, false); assert.equal((await readPdf(g.subarray(0, 40))).error.code, 'unreadable_pdf');
  assert.equal((await readPdf(B('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF'))).ok, false);
  { const r = await readPdf(B('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 1 0 R >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF')); assert.equal(r.hasTextLayer, false); assert.equal(r.charCount, 0); assert.match(r.note, /No text layer/); } // recovered as a blank page: reported honestly, never as text
  globalThis.__pwned = false; const js = await readPdf(pdfN(1, '/OpenAction << /S /JavaScript /JS (globalThis.__pwned=true;) >> ')); assert.equal(js.ok, true); assert.equal(js.activeContent, true); assert.match(js.activeContentNote, /NOT executed/); assert.equal(globalThis.__pwned, false); assert.equal((await readPdf(pdfN(1))).activeContent, false);
});
