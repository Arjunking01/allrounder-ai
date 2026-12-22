import test from 'node:test';
import assert from 'node:assert/strict';
import { readLocalSpreadsheetFile } from '../src/lib/local-files.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function makeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data || 'x', 'utf8');
    const compressedSize = entry.compressedSize ?? data.length;
    const uncompressedSize = entry.uncompressedSize ?? data.length;
    const method = entry.method ?? 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(compressedSize, 18); local.writeUInt32LE(uncompressedSize, 22); local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10); central.writeUInt32LE(compressedSize, 20); central.writeUInt32LE(uncompressedSize, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(localOffset, 42);
    centralParts.push(central, name);
    localOffset += local.length + name.length + data.length;
  }
  const central = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(central.length, 12); eocd.writeUInt32LE(localOffset, 16);
  return new Blob([Buffer.concat([...localParts, central, eocd])], { type: XLSX_MIME });
}

function fakeParser({ ref = 'A1:B2', rows = [['Name', 'Status'], ['Task', 'Done']] } = {}) {
  return {
    read() { return { SheetNames: ['Tasks'], Sheets: { Tasks: { '!ref': ref } } }; },
    utils: {
      decode_range() {
        const match = /^A1:([A-Z]+)(\d+)$/.exec(ref);
        if (!match) throw new Error('bad range');
        const col = [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
        return { s: { r: 0, c: 0 }, e: { r: Number(match[2]) - 1, c: col } };
      },
      sheet_to_json() { return rows; }
    }
  };
}

function validEntries(overrides = {}) {
  return [
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: 'xl/workbook.xml', data: '<workbook/>' },
    ...overrides.extraEntries || []
  ];
}

function fileFrom(blob, name = 'tasks.xlsx', type = XLSX_MIME) {
  const file = new Blob([blob], { type });
  Object.defineProperty(file, 'name', { value: name });
  return file;
}

test('XLSX reader extracts bounded worksheet text in the browser', async () => {
  const file = fileFrom(makeZip(validEntries()));
  const result = await readLocalSpreadsheetFile(file, fakeParser());
  assert.match(result.text, /## Tasks/);
  assert.match(result.text, /Name \| Status/);
  assert.match(result.text, /Task \| Done/);
  assert.equal(result.extension, 'xlsx');
  assert.equal(result.sheets[0].rows, 2);
  assert.equal(result.cellCount, 4);
});

test('XLSX reader rejects legacy, macro-enabled and MIME-mismatched files', async () => {
  const blob = makeZip(validEntries());
  await assert.rejects(readLocalSpreadsheetFile(fileFrom(blob, 'old.xls'), fakeParser()), /Only modern .xlsx/);
  await assert.rejects(readLocalSpreadsheetFile(fileFrom(blob, 'macro.xlsm'), fakeParser()), /Only modern .xlsx/);
  await assert.rejects(readLocalSpreadsheetFile(fileFrom(blob, 'tasks.xlsx', 'image/png'), fakeParser()), /MIME type/);
});

test('XLSX reader rejects archives without required workbook parts', async () => {
  const file = fileFrom(makeZip([{ name: 'notes.txt', data: 'not xlsx' }]));
  await assert.rejects(readLocalSpreadsheetFile(file, fakeParser()), /required XLSX workbook files/);
});

test('XLSX reader rejects high compression ratios before parser invocation', async () => {
  const entries = [
    { name: '[Content_Types].xml', data: 'x' },
    { name: 'xl/workbook.xml', data: 'x' },
    { name: 'xl/worksheets/sheet1.xml', data: 'x', method: 8, compressedSize: 1, uncompressedSize: 1001 }
  ];
  const file = fileFrom(makeZip(entries));
  const parser = fakeParser();
  parser.read = () => { throw new Error('must not reach parser'); };
  await assert.rejects(readLocalSpreadsheetFile(file, parser), /unsafe compression ratio/);
});

test('XLSX reader rejects oversized worksheet dimensions and excessive cells', async () => {
  const file = fileFrom(makeZip(validEntries()));
  await assert.rejects(readLocalSpreadsheetFile(file, fakeParser({ ref: 'A1:C20001' })), /exceeds 20000 rows or 100 columns/);
  await assert.rejects(readLocalSpreadsheetFile(file, fakeParser({ ref: 'A1:Z20000' })), /500,000-cell extraction limit/);
});

test('XLSX reader rejects oversized archive files', async () => {
  const file = fileFrom(new Blob([new Uint8Array(20 * 1024 * 1024 + 1)], { type: XLSX_MIME }));
  await assert.rejects(readLocalSpreadsheetFile(file, fakeParser()), /Workbook is too large/);
});
