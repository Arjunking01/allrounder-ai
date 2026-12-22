// Phase D: adversarial ZIP inspection. All fixtures are crafted in memory; nothing is extracted to disk. MOCKED = no real-world archives.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { inspectZip, readEntry, scanArchive, checkEntryName } from '../api/_lib/zip-inspector.js';
import { makeZip } from './zip-fixture.js';
const rej = (m, reason) => m.rejected.some(r => r.reason === reason);
const good = () => makeZip([{ name: 'package.json', data: JSON.stringify({ scripts: { test: 'x', build: 'y' }, dependencies: { react: '18' }, devDependencies: { vite: '5' } }) }, { name: 'src/', data: '', method: 0, mode: 0o040755 }, { name: 'src/App.jsx', data: 'export default 1' }, { name: 'README.md', data: '# hi' }, { name: 'package-lock.json', data: '{}' }, { name: 'test/a.test.js', data: 'x' }]);

test('valid ZIP: manifest, checksum, types, project overview, nothing executed', () => {
  const z = good(), r = inspectZip(z); assert.equal(r.ok, true); assert.equal(r.manifest.sha256, createHash('sha256').update(z).digest('hex')); assert.equal(r.manifest.entryCount, 6); assert.equal(r.manifest.rejected.length, 0);
  assert.ok(r.manifest.entries.some(e => e.type === 'directory' && e.name === 'src')); const s = scanArchive(z, r.manifest); assert.equal(s.overview.framework, 'React + Vite'); assert.equal(s.overview.packageManager, 'npm'); assert.deepEqual(s.overview.scripts, ['test', 'build']); assert.equal(s.overview.hasTests, true); assert.match(s.overview.note, /No code/);
});
test('empty ZIP and non-ZIP / truncated / corrupt are rejected cleanly (no throw)', () => {
  assert.equal(inspectZip(makeZip([])).ok, true); assert.equal(inspectZip(makeZip([])).manifest.entryCount, 0);
  assert.equal(inspectZip(Buffer.from('hello world, definitely not a zip file at all')).errors[0].code, 'not_a_zip'); assert.equal(inspectZip(makeZip([{ name: 'a', data: 'x' }], { truncate: 10 })).errors[0].code, 'no_central_directory');
  const bad = makeZip([{ name: 'a', data: 'x' }]); bad.writeUInt32LE(0xdeadbeef, bad.length - 22 + 16); assert.equal(inspectZip(bad).ok, false); assert.equal(inspectZip('str').errors[0].code, 'not_a_buffer');
});
for (const [name, reason] of [['../../etc/passwd', 'path_traversal'], ['a/../../b', 'path_traversal'], ['/etc/passwd', 'absolute_path'], ['C:/Windows/x', 'drive_path'], ['a\\..\\b', 'backslash'], ['%2e%2e/%2e%2e/x', 'encoded_traversal'], ['a/./b', 'non_normalised_path'], ['a//b', 'non_normalised_path'], ['bad\u0000name', 'control_character'], ['x'.repeat(300), 'name_too_long']])
  test(`hostile name "${name.slice(0, 22).replace(/\u0000/g, '\\0')}" → ${reason}`, () => { const m = inspectZip(makeZip([{ name, data: 'x' }, { name: 'ok.txt', data: 'y' }])).manifest; assert.ok(rej(m, reason), JSON.stringify(m.rejected)); assert.deepEqual(m.entries.map(e => e.name), ['ok.txt']); });
test('symlink and special-file entries are rejected', () => { const m = inspectZip(makeZip([{ name: 'link', data: '../../etc', mode: 0o120777 }, { name: 'fifo', data: '', mode: 0o010644 }, { name: 'dev', data: '', mode: 0o060644 }, { name: 'f', data: 'x' }])).manifest; assert.equal(m.rejected.filter(r => r.reason === 'symlink').length, 1); assert.equal(m.rejected.filter(r => r.reason === 'special_file').length, 2); assert.equal(m.entryCount, 1); });
test('duplicate paths: exact, case-insensitive and Unicode-normalised collisions', () => { const m = inspectZip(makeZip([{ name: 'a.txt', data: '1' }, { name: 'A.TXT', data: '2' }, { name: 'caf\u00e9.txt', data: '3' }, { name: 'cafe\u0301.txt', data: '4' }])).manifest; assert.equal(m.rejected.filter(r => r.reason === 'duplicate_path').length, 2); assert.equal(m.entryCount, 2); });
test('nested archives are flagged and never opened; sensitive filenames flagged', () => { const m = inspectZip(makeZip([{ name: 'inner.zip', data: good() }, { name: 'vendor/lib.tar.gz', data: 'x' }, { name: '.env', data: 'A=1' }, { name: 'keys/id_rsa', data: 'k' }, { name: 'server.pem', data: 'p' }, { name: 'src/ok.js', data: 'y' }])).manifest; assert.equal(m.nested.length, 2); assert.ok(m.nested.every(n => n.action === 'not_opened')); assert.deepEqual(m.sensitive.map(s => s.name).sort(), ['.env', 'keys/id_rsa', 'server.pem']); });
test('limits: too many entries, archive too large, entry too large, total expanded too large', () => {
  assert.equal(inspectZip(makeZip(Array.from({ length: 12 }, (_, i) => ({ name: `f${i}`, data: 'x' }))), { maxEntries: 10 }).errors[0].code, 'too_many_entries'); assert.equal(inspectZip(good(), { maxArchiveBytes: 100 }).errors[0].code, 'archive_too_large');
  assert.ok(rej(inspectZip(makeZip([{ name: 'big', data: Buffer.alloc(5000, 1) }]), { maxEntryExpanded: 1000 }).manifest, 'entry_too_large')); assert.equal(inspectZip(makeZip([{ name: 'a', data: Buffer.alloc(900, 1) }, { name: 'b', data: Buffer.alloc(900, 2) }]), { maxTotalExpanded: 1000 }).errors[0].code, 'total_expanded_too_large');
});
test('decompression bomb: real high-ratio data and a LYING header are both rejected; ratio limit applies before any decompression', () => {
  const bomb = makeZip([{ name: 'zeros.bin', data: Buffer.alloc(5 * 1024 * 1024, 0) }]); assert.ok(rej(inspectZip(bomb).manifest, 'compression_ratio'));
  const lying = makeZip([{ name: 'l.bin', data: Buffer.alloc(100000, 0), uncomp: 10 }]); const e = inspectZip(lying).manifest.entries[0]; assert.throws(() => readEntry(lying, e), x => x.code === 'size_mismatch');
});
test('CRC mismatch, truncated entry data and unsupported / encrypted entries are caught', () => {
  const z = makeZip([{ name: 'a.txt', data: 'hello world, hello world' , crc: 123 }]); assert.throws(() => readEntry(z, inspectZip(z).manifest.entries[0]), x => x.code === 'crc_mismatch');
  const t = makeZip([{ name: 'a.txt', data: 'hello world', comp: 500, method: 0 }]); assert.throws(() => readEntry(t, inspectZip(t).manifest.entries[0]), x => ['truncated', 'size_mismatch'].includes(x.code));
  const m = inspectZip(makeZip([{ name: 'enc', data: 'x', flags: 1 }, { name: 'bz', data: 'x', method: 12 }])).manifest; assert.ok(rej(m, 'encrypted')); assert.ok(rej(m, 'unsupported_compression'));
});
test('ZIP64 / multi-disk sentinels are refused, not guessed', () => { const z = makeZip([{ name: 'a', data: 'x' }]); const a = Buffer.from(z); a.writeUInt16LE(0xffff, a.length - 22 + 10); assert.equal(inspectZip(a).errors[0].code, 'zip64_unsupported'); const b = Buffer.from(z); b.writeUInt16LE(1, b.length - 22 + 4); assert.equal(inspectZip(b).errors[0].code, 'multi_disk'); });
test('secrets: credential-like content is flagged (without echoing it) and bounded scanning respects budgets', () => {
  const z = makeZip([{ name: 'config.js', data: 'const k = "sk-abcdefghijklmnopqrstuvwxyz123456";' }, { name: 'key.txt', data: '-----BEGIN PRIVATE KEY-----\nMIIEv\n-----END PRIVATE KEY-----' }, { name: 'clean.js', data: 'ok' }]); const m = inspectZip(z).manifest; const s = scanArchive(z, m);
  assert.deepEqual(s.flagged.map(f => f.name).sort(), ['config.js', 'key.txt']); assert.ok(!JSON.stringify(s).includes('abcdefghijklmnopqrstuvwxyz')); assert.ok(s.scannedBytes <= 2 * 1024 * 1024);
  const many = makeZip(Array.from({ length: 100 }, (_, i) => ({ name: `f${i}.js`, data: 'x' }))); assert.ok(scanArchive(many, inspectZip(many).manifest).scannedFiles <= 40);
});
test('filename helper: ordinary nested names pass; the inspector never touches the filesystem', async () => {
  assert.equal(checkEntryName('src/components/App.jsx').ok, true); assert.equal(checkEntryName('dir/').ok, true); const { writeFileSync, mkdirSync } = await import('node:fs'); assert.ok(typeof writeFileSync === 'function' && typeof mkdirSync === 'function');
  const src = (await import('node:fs')).readFileSync(new URL('../api/_lib/zip-inspector.js', import.meta.url), 'utf8'); assert.ok(!/writeFile|mkdir|createWriteStream|child_process|exec\(|spawn/.test(src.replace(/\/\/.*$/gm, '')), 'inspector must not write files or spawn processes');
});

// ---- Mission artifact integration (API, MOCKED session) ----
import { EventEmitter } from 'node:events';
import { TaskStore, MemoryAdapter, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { setSession } from '../api/_lib/auth.js';
import missionsRoute from '../api/missions.js';
const sess = () => { const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r); return r.headers['Set-Cookie'].split(';')[0]; };
const api = async (cookie, body) => { const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader() {} }; await missionsRoute(Object.assign(new EventEmitter(), { method: 'POST', body, query: {}, headers: { cookie } }), res); return res; };
test('API inspect_zip: registers an input artifact REFERENCE with checksum + version; never stores contents; re-upload of identical bytes is idempotent; new bytes → version 2', async () => {
  process.env.SESSION_SECRET = 'zip-secret'; setTaskStoreForTests(new TaskStore(new MemoryAdapter())); const ck = sess(); const id = (await api(ck, { action: 'create', mission: { title: 'proj' } })).data.mission.id;
  const z = good(); const r = await api(ck, { action: 'inspect_zip', id, name: '../../my project.zip', contentBase64: z.toString('base64') }); assert.equal(r.statusCode, 200, JSON.stringify(r.data)); assert.equal(r.data.executed, false);
  const a = r.data.mission.artifacts.inputs[0]; assert.equal(a.sha256, createHash('sha256').update(z).digest('hex')); assert.equal(a.name, 'my project.zip'); assert.equal(a.version, 1); assert.ok(!JSON.stringify(r.data.mission).includes('export default 1'), 'no file contents in mission state');
  assert.equal((await api(ck, { action: 'inspect_zip', id, name: 'my project.zip', contentBase64: z.toString('base64') })).data.mission.artifacts.inputs.length, 1);
  const z2 = makeZip([{ name: 'a.txt', data: 'changed' }]); assert.equal((await api(ck, { action: 'inspect_zip', id, name: 'my project.zip', contentBase64: z2.toString('base64') })).data.mission.artifacts.inputs.at(-1).version, 2);
});
test('API inspect_zip: hostile archive → 422 with code; secrets flagged; other session cannot attach to this mission; oversize refused', async () => {
  setTaskStoreForTests(new TaskStore(new MemoryAdapter())); const ck = sess(), other = sess(); const id = (await api(ck, { action: 'create', mission: { title: 'p' } })).data.mission.id;
  const bad = await api(ck, { action: 'inspect_zip', id, name: 'x.zip', contentBase64: Buffer.from('not a zip at all, nope').toString('base64') }); assert.equal(bad.statusCode, 422); assert.equal(bad.data.code, 'not_a_zip');
  const sec = makeZip([{ name: '.env', data: 'K=1' }, { name: 'a.js', data: 'const k="sk-abcdefghijklmnopqrstuvwxyz123456"' }]); const ok = await api(ck, { action: 'inspect_zip', id, name: 's.zip', contentBase64: sec.toString('base64') });
  assert.equal(ok.data.inspection.sensitive.length, 1); assert.equal(ok.data.inspection.flagged.length, 1); assert.ok(!JSON.stringify(ok.data).includes('abcdefghijklmnopqrstuvwxyz'));
  assert.equal((await api(other, { action: 'inspect_zip', id, name: 's.zip', contentBase64: sec.toString('base64') })).statusCode, 404);
  assert.equal((await api(ck, { action: 'inspect_zip', id, name: 'b.zip', contentBase64: 'A'.repeat(4_000_001) })).statusCode, 413);
});
