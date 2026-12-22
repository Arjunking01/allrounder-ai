// Phase 4.2j: dependency-free, deterministic .xlsx WRITER (export only).
// Replaces the vulnerable `xlsx@0.18.5` package (GHSA-4r6h-8v6p-xvw6, GHSA-5pgg-2g8v-p4x9), which was
// imported only for export. This module can NOT read or parse workbooks and must never grow a reader:
// workbook reading stays disabled (src/lib/security-flags.js).
//
// Safety properties (all covered by test/phase-42j-workbook-writer.test.js):
//  - every cell is written as an inline STRING (or a finite number / boolean); nothing is ever written as a
//    formula (<f>), so exported chat text such as "=HYPERLINK(...)" is data, never executable;
//  - text is XML-escaped and XML-1.0-illegal characters are removed (a stray control character would
//    otherwise make Excel report the file as corrupt); cells are capped at Excel's 32,767-character limit;
//  - sheet names are validated against Excel's rules and rows/columns against Excel's hard limits - the
//    writer throws instead of emitting a corrupt workbook;
//  - output is byte-for-byte deterministic for the same input (fixed ZIP timestamps, fixed entry order).

export const MAX_CELL_CHARS = 32767;
export const MAX_ROWS = 1048576;
export const MAX_COLS = 16384;
export const MAX_SHEET_NAME = 31;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export { XLSX_MIME };

const enc = new TextEncoder();

// ---------- text safety ----------
// XML 1.0 legal: #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF]
export function cleanXmlText(value) {
  let s = String(value);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (n >= 0xdc00 && n <= 0xdfff) { out += s[i] + s[i + 1]; i++; }
      continue; // lone high surrogate dropped
    }
    if (c >= 0xdc00 && c <= 0xdfff) continue; // lone low surrogate dropped
    if (c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xfffd)) out += s[i];
  }
  return out;
}
function capChars(s) {
  if (s.length <= MAX_CELL_CHARS) return s;
  let end = MAX_CELL_CHARS;
  const c = s.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end--; // never split a surrogate pair
  return s.slice(0, end);
}
export function escapeXml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// ---------- sheet model ----------
export function validateSheetName(name) {
  const n = String(name);
  if (!n.length || n.length > MAX_SHEET_NAME) throw new Error(`Invalid sheet name length: "${n}"`);
  if (/[\[\]:*?\/\\]/.test(n) || n.startsWith("'") || n.endsWith("'")) throw new Error(`Invalid sheet name: "${n}"`);
  return n;
}
export function columnLetters(index) { // 0 -> A, 25 -> Z, 26 -> AA
  let n = index + 1, s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
function cellXml(ref, value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`;
  if (typeof value === 'boolean') return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
  const text = capChars(cleanXmlText(typeof value === 'object' ? JSON.stringify(value) : value));
  if (text === '') return '';
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}
// Mirrors XLSX.utils.json_to_sheet for flat records: header row = keys in first-seen order, then one row per record.
export function sheetXml(records) {
  const headers = [];
  const seen = new Set();
  for (const r of records) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); headers.push(k); }
  if (!headers.length) return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>';
  if (headers.length > MAX_COLS) throw new Error('Too many columns for an .xlsx sheet.');
  if (records.length + 1 > MAX_ROWS) throw new Error('Too many rows for an .xlsx sheet.');
  const rows = [];
  rows.push(`<row r="1">${headers.map((h, c) => cellXml(`${columnLetters(c)}1`, h)).join('')}</row>`);
  records.forEach((rec, i) => {
    const r = i + 2;
    rows.push(`<row r="${r}">${headers.map((h, c) => cellXml(`${columnLetters(c)}${r}`, rec[h])).join('')}</row>`);
  });
  const dim = `A1:${columnLetters(headers.length - 1)}${records.length + 1}`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="${dim}"/><sheetData>${rows.join('')}</sheetData></worksheet>`;
}

// ---------- ZIP (STORE or DEFLATE) ----------
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
async function deflateRawDefault(bytes) {
  if (typeof CompressionStream !== 'function') return null; // fall back to STORE
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const DOS_TIME = 0, DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01 00:00:00, fixed for deterministic output
export async function zipBytes(entries, { deflateRaw = deflateRawDefault } = {}) {
  const parts = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name), data = e.data instanceof Uint8Array ? e.data : enc.encode(e.data);
    const crc = crc32(data);
    let method = 0, body = data;
    const packed = await deflateRaw(data);
    if (packed && packed.length < data.length) { method = 8; body = packed; }
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0, true); lh.setUint16(8, method, true);
    lh.setUint16(10, DOS_TIME, true); lh.setUint16(12, DOS_DATE, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, body.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, body);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0, true); ch.setUint16(10, method, true);
    ch.setUint16(12, DOS_TIME, true); ch.setUint16(14, DOS_DATE, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, body.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + body.length;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true); eocd.setUint16(8, entries.length, true); eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, cdSize, true); eocd.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let pos = 0; for (const p of all) { out.set(p, pos); pos += p.length; }
  return out;
}

// ---------- workbook ----------
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** sheets: [{ name: string, rows: Array<Record<string, string|number|boolean|null|undefined>> }] */
export async function buildWorkbookBytes(sheets, options) {
  if (!Array.isArray(sheets) || !sheets.length) throw new Error('A workbook needs at least one sheet.');
  const names = sheets.map(s => validateSheetName(s.name));
  if (new Set(names.map(n => n.toLowerCase())).size !== names.length) throw new Error('Sheet names must be unique (case-insensitive).');
  const entries = [
    { name: '[Content_Types].xml', data: `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` },
    { name: '_rels/.rels', data: `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets>${names.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="${NS_REL}/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(Array.isArray(s.rows) ? s.rows : []) })),
  ];
  return zipBytes(entries, options);
}

/** Browser download. Not unit-tested for DOM; buildWorkbookBytes carries all the logic. */
export async function downloadWorkbook(sheets, filename) {
  const bytes = await buildWorkbookBytes(sheets);
  const url = URL.createObjectURL(new Blob([bytes], { type: XLSX_MIME }));
  try {
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
  } finally { setTimeout(() => URL.revokeObjectURL(url), 10000); }
}
