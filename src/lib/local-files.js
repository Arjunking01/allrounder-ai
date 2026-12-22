const MAX_TEXT_FILE_BYTES = 50000;
const MAX_XLSX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_XLSX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 1000;
const MAX_XLSX_SHEETS = 20;
const MAX_SHEET_ROWS = 20000;
const MAX_SHEET_COLUMNS = 100;
const MAX_TOTAL_CELLS = 500000;
const MAX_EXTRACTED_CHARS = 50000;
const ALLOWED_EXTENSIONS = new Set(['txt', 'md', 'json', 'csv']);
const MIME_BY_EXTENSION = {
  txt: new Set(['', 'text/plain']),
  md: new Set(['', 'text/plain', 'text/markdown']),
  json: new Set(['', 'text/plain', 'application/json', 'text/json']),
  csv: new Set(['', 'text/plain', 'text/csv', 'application/csv', 'application/vnd.ms-excel'])
};
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function readLocalTextFile(file) {
  if (!file || typeof file !== 'object' || typeof file.arrayBuffer !== 'function') throw new Error('Choose a readable local file.');
  const name = String(file.name || '');
  const extension = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  if (!ALLOWED_EXTENSIONS.has(extension)) throw new Error('Supported local text files: .txt, .md, .json and .csv.');
  const mime = String(file.type || '').toLowerCase().split(';')[0].trim();
  if (!MIME_BY_EXTENSION[extension].has(mime)) throw new Error('The file extension and MIME type do not match a supported text format.');
  if (!Number.isFinite(file.size) || file.size <= 0) throw new Error('The selected file is empty or unreadable.');
  if (file.size > MAX_TEXT_FILE_BYTES) throw new Error(`File is too large. Maximum: ${MAX_TEXT_FILE_BYTES.toLocaleString()} bytes.`);
  const buffer = await file.arrayBuffer();
  if (buffer.byteLength > MAX_TEXT_FILE_BYTES) throw new Error('The file exceeds the safe read limit.');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { throw new Error('The file is not valid UTF-8 text.'); }
  if (!text.trim()) throw new Error('The selected file contains no text.');
  if (text.includes('\0')) throw new Error('Binary content is not accepted by the local text reader.');
  return { name: name.slice(0, 160), text: text.replace(/^\uFEFF/, ''), bytes: buffer.byteLength, extension };
}

function inspectZipContainer(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const minimumEocd = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let offset = bytes.length - 22; offset >= minimumEocd; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) throw new Error('This is not a valid XLSX ZIP container.');
  const commentLength = view.getUint16(eocd + 20, true);
  if (eocd + 22 + commentLength !== bytes.length) throw new Error('The XLSX container has an invalid ending.');
  const diskNumber = view.getUint16(eocd + 4, true);
  const centralDisk = view.getUint16(eocd + 6, true);
  const diskEntries = view.getUint16(eocd + 8, true);
  const entries = view.getUint16(eocd + 10, true);
  if (diskNumber !== 0 || centralDisk !== 0 || diskEntries !== entries) throw new Error('Multi-disk ZIP archives are not supported.');
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (entries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) throw new Error('ZIP64 workbooks are not supported by the safe local reader.');
  if (!entries || entries > MAX_ZIP_ENTRIES) throw new Error(`Workbook archive must contain between 1 and ${MAX_ZIP_ENTRIES} entries.`);
  const centralEnd = centralOffset + centralSize;
  if (centralOffset < 0 || centralEnd > eocd || centralSize > 1024 * 1024) throw new Error('The XLSX directory is outside the allowed bounds.');
  let cursor = centralOffset;
  let totalUncompressed = 0;
  let hasWorkbook = false;
  let hasContentTypes = false;
  for (let index = 0; index < entries; index++) {
    if (cursor + 46 > centralEnd || view.getUint32(cursor, true) !== 0x02014b50) throw new Error('The XLSX archive directory is malformed.');
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressed = view.getUint32(cursor + 20, true);
    const uncompressed = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const entryCommentLength = view.getUint16(cursor + 32, true);
    const entryEnd = cursor + 46 + nameLength + extraLength + entryCommentLength;
    if (!nameLength || entryEnd > centralEnd) throw new Error('The XLSX archive contains an invalid entry.');
    if (flags & 0x0001) throw new Error('Encrypted workbooks are not supported.');
    if (![0, 8].includes(method)) throw new Error('The XLSX archive uses an unsupported compression method.');
    if (compressed === 0xffffffff || uncompressed === 0xffffffff) throw new Error('ZIP64 entries are not supported.');
    if (uncompressed > MAX_XLSX_UNCOMPRESSED_BYTES || compressed > MAX_XLSX_FILE_BYTES) throw new Error('A workbook archive entry exceeds the safe size limit.');
    if (uncompressed > 0 && (compressed === 0 || uncompressed / compressed > 100)) throw new Error('The workbook has an unsafe compression ratio.');
    totalUncompressed += uncompressed;
    if (totalUncompressed > MAX_XLSX_UNCOMPRESSED_BYTES) throw new Error('The expanded workbook exceeds the 100 MB safety limit.');
    const entryName = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    if (entryName === 'xl/workbook.xml') hasWorkbook = true;
    if (entryName === '[Content_Types].xml') hasContentTypes = true;
    cursor = entryEnd;
  }
  if (cursor !== centralEnd || !hasWorkbook || !hasContentTypes) throw new Error('The archive does not contain the required XLSX workbook files.');
  return { entries, uncompressedBytes: totalUncompressed };
}


export async function inspectXlsxArchiveFile(file) {
  if (!file || typeof file !== 'object' || typeof file.arrayBuffer !== 'function') throw new Error('Choose a readable spreadsheet.');
  const name = String(file.name || '');
  if (!name.toLowerCase().endsWith('.xlsx')) throw new Error('Only modern .xlsx workbooks are supported.');
  const mime = String(file.type || '').toLowerCase().split(';')[0].trim();
  if (mime && mime !== XLSX_MIME && mime !== 'application/zip' && mime !== 'application/octet-stream') throw new Error('The file MIME type does not match an XLSX workbook.');
  if (!Number.isFinite(file.size) || file.size < 22) throw new Error('The selected workbook is empty or unreadable.');
  if (file.size > MAX_XLSX_FILE_BYTES) throw new Error('Workbook is too large. Maximum: 20 MB.');
  const buffer = await file.arrayBuffer();
  if (buffer.byteLength > MAX_XLSX_FILE_BYTES) throw new Error('The workbook exceeds the safe read limit.');
  const archive = inspectZipContainer(buffer);
  if (new Uint8Array(buffer)[0] !== 0x50 || new Uint8Array(buffer)[1] !== 0x4b) throw new Error('The selected file is not an XLSX workbook.');
  return { buffer, archive };
}

export function validateXlsxWorkbookStructure(workbook, xlsx) {
  const names = Array.isArray(workbook?.SheetNames) ? workbook.SheetNames : [];
  if (!names.length || names.length > MAX_XLSX_SHEETS) throw new Error(`Workbook must contain between 1 and ${MAX_XLSX_SHEETS} worksheets.`);
  let totalCells = 0;
  for (const rawName of names) {
    const sheet = workbook.Sheets?.[rawName];
    if (!sheet || typeof sheet['!ref'] !== 'string') continue;
    let range;
    try { range = xlsx.utils.decode_range(sheet['!ref']); }
    catch { throw new Error(`Worksheet "${String(rawName).slice(0,31)}" has an invalid cell range.`); }
    const rowCount = range.e.r - range.s.r + 1;
    const columnCount = range.e.c - range.s.c + 1;
    if (range.s.r < 0 || range.s.c < 0 || rowCount < 1 || columnCount < 1 || rowCount > MAX_SHEET_ROWS || columnCount > MAX_SHEET_COLUMNS) throw new Error(`Worksheet "${String(rawName).slice(0,31)}" exceeds ${MAX_SHEET_ROWS} rows or ${MAX_SHEET_COLUMNS} columns.`);
    totalCells += rowCount * columnCount;
    if (totalCells > MAX_TOTAL_CELLS) throw new Error(`Workbook exceeds the ${MAX_TOTAL_CELLS.toLocaleString()}-cell safety limit.`);
  }
  return { sheets: names.length, cells: totalCells };
}

export async function readLocalSpreadsheetFile(file, xlsx) {
  if (!file || typeof file !== 'object' || typeof file.arrayBuffer !== 'function') throw new Error('Choose a readable local spreadsheet.');
  const name = String(file.name || '');
  if (!xlsx?.read || !xlsx?.utils?.decode_range || !xlsx?.utils?.sheet_to_json) throw new Error('Spreadsheet reader is unavailable.');
  const { buffer, archive } = await inspectXlsxArchiveFile(file);
  let workbook;
  try { workbook = xlsx.read(buffer, { type: 'array', cellFormula: false, cellHTML: false, cellStyles: false, bookVBA: false, WTF: true }); }
  catch { throw new Error('The workbook could not be parsed. It may be damaged or unsupported.'); }
  const names = Array.isArray(workbook?.SheetNames) ? workbook.SheetNames : [];
  if (!names.length || names.length > MAX_XLSX_SHEETS) throw new Error(`Workbook must contain between 1 and ${MAX_XLSX_SHEETS} worksheets.`);
  let totalCells = 0;
  let extracted = '';
  const includedSheets = [];
  for (const rawName of names) {
    const sheetName = String(rawName || '').replace(/[\r\n\t]/g, ' ').slice(0, 31) || 'Sheet';
    const sheet = workbook.Sheets?.[rawName];
    if (!sheet || typeof sheet['!ref'] !== 'string') continue;
    let range;
    try { range = xlsx.utils.decode_range(sheet['!ref']); }
    catch { throw new Error(`Worksheet "${sheetName}" has an invalid cell range.`); }
    const rowCount = range.e.r - range.s.r + 1;
    const columnCount = range.e.c - range.s.c + 1;
    if (range.s.r < 0 || range.s.c < 0 || rowCount < 1 || columnCount < 1 || rowCount > MAX_SHEET_ROWS || columnCount > MAX_SHEET_COLUMNS) {
      throw new Error(`Worksheet "${sheetName}" exceeds ${MAX_SHEET_ROWS} rows or ${MAX_SHEET_COLUMNS} columns.`);
    }
    totalCells += rowCount * columnCount;
    if (totalCells > MAX_TOTAL_CELLS) throw new Error(`Workbook exceeds the ${MAX_TOTAL_CELLS.toLocaleString()}-cell extraction limit.`);
    let rows;
    try { rows = xlsx.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '', blankrows: false, range: sheet['!ref'] }); }
    catch { throw new Error(`Worksheet "${sheetName}" could not be read safely.`); }
    const lines = rows.map(row => (Array.isArray(row) ? row : []).slice(0, MAX_SHEET_COLUMNS).map(value => String(value ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, 500)).join(' | '));
    const section = `## ${sheetName}\n${lines.join('\n')}`;
    if (extracted.length + section.length + 2 > MAX_EXTRACTED_CHARS) throw new Error('Extracted workbook text exceeds the 50,000-character limit.');
    extracted += `${extracted ? '\n\n' : ''}${section}`;
    includedSheets.push({ name: sheetName, rows: rowCount, columns: columnCount });
  }
  if (!extracted.trim()) throw new Error('The workbook contains no readable worksheet data.');
  return { name: name.slice(0, 160), text: extracted, bytes: buffer.byteLength, extension: 'xlsx', archiveEntries: archive.entries, expandedBytes: archive.uncompressedBytes, sheets: includedSheets, cellCount: totalCells };
}
