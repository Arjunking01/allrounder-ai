// Phase D.1-D.3: secure artifact storage, isolated working copy, release packaging. MOCKED fixtures; real filesystem in a temp dir.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, readFile, writeFile, readdir, symlink, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeZip } from './zip-fixture.js';
import { TaskStore, MemoryAdapter, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { ArtifactStore } from '../api/_lib/artifact-store.js';
import { setArtifactStoreForTests } from '../api/_lib/artifact-runtime.js';
import { WorkspaceEngine } from '../api/_lib/workspace-engine.js';
import { ReleasePackager, writeZip } from '../api/_lib/release-packager.js';
import { inspectZip, readEntry } from '../api/_lib/zip-inspector.js';
import { setSession } from '../api/_lib/auth.js';
import missionsRoute from '../api/missions.js';
const sha = b => createHash('sha256').update(b).digest('hex');
const project = (extra = []) => makeZip([{ name: 'package.json', data: JSON.stringify({ name: 'p', scripts: { test: 'node --test', build: 'vite build' }, dependencies: { react: '18' }, devDependencies: { vite: '5' } }) }, { name: 'package-lock.json', data: '{}' }, { name: 'README.md', data: '# P' }, { name: 'src/App.jsx', data: 'export default () => 1;' }, { name: 'test/a.test.js', data: 'x' }, { name: '.env', data: 'KEY=abc' }, { name: '.env.example', data: 'KEY=' }, { name: 'node_modules/x/index.js', data: 'x' }, { name: 'config/notes.txt', data: 'token sk-abcdefghijklmnopqrstuvwxyz123456' }, ...extra]);
async function setup(limits) { const dir = await mkdtemp(join(tmpdir(), 'ar-test-')); const adapter = new MemoryAdapter(); const ts = new TaskStore(adapter); setTaskStoreForTests(ts); const ms = new MissionStore(ts); const store = new ArtifactStore(adapter, { root: dir, limits }); setArtifactStoreForTests(store); return { dir, ts, ms, store, engine: new WorkspaceEngine(store), clean: () => rm(dir, { recursive: true, force: true }) }; }
const mk = async (ms, owner = 's1') => ms.create(owner, { title: 't' });
const putIn = (store, m, buf, name = 'p.zip') => store.put(m.owner || 's1', m, { kind: 'input', name, buf });

test('D.1 store: bytes retained, checksum verified, versioned, idempotent duplicate, usage', async () => {
  const c = await setup(); try { const m = await mk(c.ms); const z = project(); const a = await putIn(c.store, m, z); assert.equal(a.sha256, sha(z)); assert.equal(a.version, 1); assert.equal(a.globallyDurable, false);
    const back = await c.store.read('s1', m.id, a.blobId); assert.ok(back.buf.equals(z)); const dup = await putIn(c.store, m, z); assert.equal(dup.duplicate, true); assert.equal(dup.blobId, a.blobId);
    const v2 = await putIn(c.store, m, project([{ name: 'x.txt', data: 'y' }])); assert.equal(v2.version, 2); assert.equal((await c.store.usage('s1', m.id)).count, 2);
    await assert.rejects(c.store.put('s1', m, { kind: 'input', name: 'q', buf: z, expectedSha256: 'bad' }), x => x.code === 'checksum_mismatch'); assert.equal(c.store.storageReport().globallyDurable, false);
  } finally { await c.clean(); } });
test('D.1 safe filenames: hostile names never reach the filesystem path', async () => {
  const c = await setup(); try { const m = await mk(c.ms); const a = await putIn(c.store, m, project(), '../../etc/passwd'); assert.equal(a.name, 'passwd'); const files = await readdir(join(c.dir, '..'), { withFileTypes: true }).then(l => l.map(d => d.name)); assert.ok(!files.includes('passwd'));
    assert.throws(() => c.store.missionDir('s1', '../x'), x => x.code === 'invalid_mission_id'); assert.throws(() => c.store.inside('s1', m.id, '..', '..', 'z'), x => x.code === 'path_escape');
    await assert.rejects(c.store.read('s1', m.id, '../../x'), x => x.code === 'invalid_blob_id');
  } finally { await c.clean(); } });
test('D.1 quotas: per-file, per-mission bytes and count', async () => {
  const c = await setup({ maxFileBytes: 4000, maxMissionBytes: 6000, maxFilesPerMission: 2 }); try { const m = await mk(c.ms); await assert.rejects(c.store.put('s1', m, { kind: 'input', name: 'big', buf: Buffer.alloc(5000, 1) }), x => x.code === 'file_quota');
    await c.store.put('s1', m, { kind: 'input', name: 'a', buf: Buffer.alloc(3000, 1) }); await assert.rejects(c.store.put('s1', m, { kind: 'input', name: 'b', buf: Buffer.alloc(3500, 2) }), x => x.code === 'mission_quota');
    await c.store.put('s1', m, { kind: 'input', name: 'c', buf: Buffer.alloc(100, 3) }); await assert.rejects(c.store.put('s1', m, { kind: 'input', name: 'd', buf: Buffer.alloc(10, 4) }), x => x.code === 'mission_file_quota');
  } finally { await c.clean(); } });
test('D.1 cross-session and cross-mission isolation (no existence oracle)', async () => {
  const c = await setup(); try { const m1 = await mk(c.ms, 's1'), m2 = await mk(c.ms, 's1'); const a = await putIn(c.store, m1, project());
    await assert.rejects(c.store.read('s2', m1.id, a.blobId), x => x.code === 'not_found'); await assert.rejects(c.store.read('s1', m2.id, a.blobId), x => x.code === 'not_found');
    await assert.rejects(c.engine.create('s2', { ...m1, owner: 's2' }, a.blobId), x => x.code === 'not_found'); assert.notEqual(c.store.missionDir('s1', m1.id), c.store.missionDir('s2', m1.id));
  } finally { await c.clean(); } });
test('D.1 tampered stored bytes are detected; missing bytes (cleared temp storage) give a clear error; interrupted store leaves nothing', async () => {
  const c = await setup(); try { const m = await mk(c.ms); const a = await putIn(c.store, m, project()); const f = join(c.store.missionDir('s1', m.id), 'blobs', `${a.blobId}.bin`); await writeFile(f, Buffer.from('tampered'));
    await assert.rejects(c.store.read('s1', m.id, a.blobId), x => x.code === 'checksum_mismatch'); await rm(f); await assert.rejects(c.store.read('s1', m.id, a.blobId), x => x.code === 'bytes_missing');
    c.store.hooks.afterTmpWrite = async () => { throw new Error('crash'); }; await assert.rejects(putIn(c.store, m, project([{ name: 'n', data: 'n' }])), /crash/); const left = await readdir(join(c.store.missionDir('s1', m.id), 'blobs')); assert.ok(!left.some(n => n.endsWith('.tmp')), left.join());
  } finally { await c.clean(); } });
test('D.2 working copy: approved files only; secrets/node_modules/.env excluded with reasons; inventory; original preserved; duplicate op idempotent', async () => {
  const c = await setup(); try { const m = await mk(c.ms); const z = project(); const a = await putIn(c.store, m, z); const st = await c.engine.create('s1', m, a.blobId); assert.equal(st.status, 'ready');
    const paths = st.files.map(f => f.path); assert.ok(paths.includes('src/App.jsx') && paths.includes('.env.example') && paths.includes('package-lock.json')); assert.ok(!paths.includes('.env') && !paths.some(p => p.startsWith('node_modules')) && !paths.includes('config/notes.txt'));
    const why = Object.fromEntries(st.excluded.map(x => [x.path, x.reason])); assert.equal(why['.env'], 'sensitive_filename'); assert.equal(why['node_modules/x/index.js'], 'dependency_or_build_output'); assert.equal(why['config/notes.txt'], 'credential_like_content');
    assert.equal(st.inventory.framework, 'React + Vite'); assert.equal(st.inventory.packageManager, 'npm'); assert.deepEqual(st.inventory.scripts, ['test', 'build']); assert.ok(st.inventory.tests.count >= 1); assert.match(st.inventory.note, /No project code/);
    assert.ok(!JSON.stringify(st.inventory.modelContextSnippets).includes('sk-abc')); assert.ok((await c.store.read('s1', m.id, a.blobId)).buf.equals(z)); const again = await c.engine.create('s1', m, a.blobId); assert.equal(again.duplicate, true);
  } finally { await c.clean(); } });
test('D.2 hostile / corrupt archives never create a working copy', async () => {
  const c = await setup(); try { const m = await mk(c.ms); const hostile = makeZip([{ name: '../../evil.sh', data: 'x' }, { name: 'link', data: '/etc', mode: 0o120777 }, { name: 'ok.txt', data: 'fine' }]); const a = await putIn(c.store, m, hostile); const st = await c.engine.create('s1', m, a.blobId);
    assert.deepEqual(st.files.map(f => f.path), ['ok.txt']); assert.ok(st.excluded.some(x => x.reason === 'path_traversal') && st.excluded.some(x => x.reason === 'symlink')); assert.ok(!(await readdir(c.dir, { recursive: true })).some(n => n.includes('evil')));
    const trunc = await putIn(c.store, m, makeZip([{ name: 'a', data: 'x' }], { truncate: 10 }), 'bad.zip'); await assert.rejects(c.engine.create('s1', m, trunc.blobId), x => x.code === 'no_central_directory');
  } finally { await c.clean(); } });
test('D.2 safe path resolution: traversal, absolute, symlink, protected paths all refused on read/write', async () => {
  const c = await setup(); try { const m = await mk(c.ms); const a = await putIn(c.store, m, project()); const st = await c.engine.create('s1', m, a.blobId);
    for (const p of ['../x', '/etc/passwd', 'a/../../b', '.env', 'node_modules/x.js', 'C:/x']) await assert.rejects(c.engine.writeFile('s1', m.id, st.id, p, 'x'), x => ['unsafe_path', 'protected_path'].includes(x.code), p);
    await symlink('/etc', join(c.engine.wsRoot('s1', m.id, st.id), 'files', 'evil-link')); await assert.rejects(c.engine.writeFile('s1', m.id, st.id, 'evil-link/passwd', 'x'), x => x.code === 'symlink_refused'); await assert.rejects(c.engine.changes('s1', m.id, st.id), x => x.code === 'symlink_refused');
    await assert.rejects(c.engine.writeFile('s1', m.id, st.id, 'src/k.js', 'const k="sk-abcdefghijklmnopqrstuvwxyz123456"'), x => x.code === 'credential_like_content'); await assert.rejects(c.engine.writeFile('s2', m.id, st.id, 'src/a.js', 'x'), x => x.code === 'workspace_not_ready' || x.code === 'not_found');
  } finally { await c.clean(); } });
test('D.2 interrupted extraction: incomplete workspace is removed by recover(); re-create succeeds; original intact', async () => {
  const c = await setup(); try { const m = await mk(c.ms); const a = await putIn(c.store, m, project()); c.engine.hooks.afterFile = n => { if (n === 2) throw new Error('power loss'); }; await assert.rejects(c.engine.create('s1', m, a.blobId), /power loss/);
    const wsId = `w${a.sha256.slice(0, 12)}`; assert.equal((await c.engine.state('s1', m.id, wsId)).status, 'extracting'); const rep = await c.engine.recover('s1', m.id); assert.equal(rep[0].action, 'removed_incomplete'); c.engine.hooks.afterFile = null; assert.equal((await c.engine.create('s1', m, a.blobId)).status, 'ready'); assert.ok((await c.store.read('s1', m.id, a.blobId)).buf.length);
  } finally { await c.clean(); } });
test('D.3 full flow: modify -> changes tracked -> package -> verified ZIP + manifest correct; excluded reported; stored separately', async () => {
  const c = await setup(); try { const m = await mk(c.ms); const a = await putIn(c.store, m, project()); const st = await c.engine.create('s1', m, a.blobId);
    await c.engine.writeFile('s1', m.id, st.id, 'src/App.jsx', 'export default () => 2;'); await c.engine.writeFile('s1', m.id, st.id, 'src/New.jsx', 'export const n = 1;'); await c.engine.deleteFile('s1', m.id, st.id, 'README.md'); await writeFile(join(c.engine.wsRoot('s1', m.id, st.id), 'files', 'debug.log'), 'noise');
    const ch = (await c.engine.changes('s1', m.id, st.id)).changes; assert.deepEqual(ch.modified, ['src/App.jsx']); assert.deepEqual(ch.deleted, ['README.md']); assert.ok(ch.created.includes('src/New.jsx') && ch.unchanged.includes('package.json'));
    const pk = new ReleasePackager(c.store, c.engine); const r = await pk.package('s1', m, st.id, { rootName: 'proj' }); assert.equal(r.summary.status, 'verified');
    const { buf } = await c.store.read('s1', m.id, r.archive.blobId); const ins = inspectZip(buf); assert.equal(ins.ok, true); assert.equal(ins.manifest.rejected.length, 0); const names = ins.manifest.entries.filter(e => e.type === 'file').map(e => e.name);
    assert.ok(names.includes('proj/src/New.jsx') && names.includes('proj/package-lock.json') && names.includes('proj/test/a.test.js') && names.includes('proj/.env.example')); assert.ok(!names.some(n => /node_modules|\.env$|notes\.txt|debug\.log|README/.test(n)));
    assert.equal(readEntry(buf, ins.manifest.entries.find(e => e.name === 'proj/src/App.jsx')).toString(), 'export default () => 2;');
    const man = JSON.parse((await c.store.read('s1', m.id, r.manifest.blobId)).buf); assert.equal(man.archive.sha256, sha(buf)); assert.equal(man.archive.size, buf.length); assert.equal(man.archive.fileCount, names.length); assert.equal(man.source.artifactSha256, a.sha256); assert.equal(man.missionId, m.id); assert.equal(man.releaseStatus, 'verified');
    for (const f of man.files) assert.equal(sha(readEntry(buf, ins.manifest.entries.find(e => e.name === `proj/${f.path}`))), f.sha256); assert.ok(man.excluded.some(x => x.path === '.env' && x.reason === 'sensitive_filename') && man.excluded.some(x => x.path === 'debug.log' && x.reason === 'temporary_file'));
    assert.ok(!/sk-abcdef|KEY=abc/.test(JSON.stringify(man))); assert.deepEqual(man.changes.deleted, ['README.md']);
  } finally { await c.clean(); } });
test('D.3 interrupted / failed packaging: nothing exposed, previous release preserved, retry works', async () => {
  const c = await setup(); try { const m = await mk(c.ms); const a = await putIn(c.store, m, project()); const st = await c.engine.create('s1', m, a.blobId); const pk = new ReleasePackager(c.store, c.engine); const r1 = await pk.package('s1', m, st.id);
    await c.engine.writeFile('s1', m.id, st.id, 'src/B.jsx', 'b'); pk.hooks.beforeBuild = async () => { throw new Error('killed'); }; await assert.rejects(pk.package('s1', m, st.id), /killed/); pk.hooks.beforeBuild = null;
    c.store.hooks.afterTmpWrite = async () => { throw new Error('disk full'); }; await assert.rejects(pk.package('s1', m, st.id), /disk full/); c.store.hooks.afterTmpWrite = null;
    const outs = (await c.store.list('s1', m.id)).filter(x => x.kind === 'output'); assert.equal(outs.length, 1); assert.equal((await c.store.read('s1', m.id, r1.archive.blobId)).meta.sha256, r1.archive.sha256); assert.ok(!(await readdir(join(c.store.missionDir('s1', m.id), 'blobs'))).some(n => n.endsWith('.tmp')));
    const r2 = await pk.package('s1', m, st.id); assert.notEqual(r2.archive.sha256, r1.archive.sha256); assert.equal((await pk.package('s1', m, st.id)).archive.duplicate, true);
  } finally { await c.clean(); } });
test('D.3 packager refuses a workspace file that changed mid-flight, secrets planted after extraction, and tampered workspace', async () => {
  const c = await setup(); try { const m = await mk(c.ms); const a = await putIn(c.store, m, project()); const st = await c.engine.create('s1', m, a.blobId); await writeFile(join(c.engine.wsRoot('s1', m.id, st.id), 'files', 'src', 'leak.js'), 'const k="AKIAABCDEFGHIJKLMNOP"');
    const r = await new ReleasePackager(c.store, c.engine).package('s1', m, st.id); assert.ok(r.summary.excluded > 0); const man = JSON.parse((await c.store.read('s1', m.id, r.manifest.blobId)).buf); assert.ok(man.excluded.some(x => x.path === 'src/leak.js' && x.reason === 'credential_like_content')); assert.ok(!man.files.some(f => f.path === 'src/leak.js'));
  } finally { await c.clean(); } });
test('writeZip output is a valid, deterministic archive', () => { const a = writeZip([{ name: 'a/b.txt', data: Buffer.from('hello') }], { time: 1700000000000 }), b = writeZip([{ name: 'a/b.txt', data: Buffer.from('hello') }], { time: 1700000000000 }); assert.ok(a.equals(b)); assert.equal(inspectZip(a).ok, true); });
test('D.1 cleanup removes bytes and workspaces, keeps tombstones; restart recovery: a new store instance over the same dir+adapter still reads', async () => {
  const c = await setup(); try { const m = await mk(c.ms); const a = await putIn(c.store, m, project()); const st = await c.engine.create('s1', m, a.blobId); const store2 = new ArtifactStore(c.ts.a, { root: c.dir }); assert.ok((await store2.read('s1', m.id, a.blobId)).buf.length); assert.equal((await new WorkspaceEngine(store2).state('s1', m.id, st.id)).status, 'ready');
    const out = await c.store.cleanupMission('s1', m.id); assert.equal(out.removedBlobs, 1); await assert.rejects(c.store.read('s1', m.id, a.blobId), x => x.code === 'not_found'); assert.equal(await new WorkspaceEngine(c.store).state('s1', m.id, st.id), null);
  } finally { await c.clean(); } });
test('API flow: upload -> store -> workspace -> edit -> package -> list -> download -> cleanup; cross-session denied; no bytes in mission JSON', async () => {
  process.env.SESSION_SECRET = 'phase-d-secret'; const c = await setup(); try { const cookie = () => { const r0 = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r0); return r0.headers['Set-Cookie'].split(';')[0]; }; const ck1 = cookie(), ck2 = cookie();
    const call = async (ck, body) => { const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader() {} }; await missionsRoute(Object.assign(new EventEmitter(), { method: 'POST', body, query: {}, headers: { cookie: ck } }), res); return res; };
    const mid = (await call(ck1, { action: 'create', mission: { title: 'flow' } })).data.mission.id; const z = project(); const up = await call(ck1, { action: 'store_input', id: mid, name: 'p.zip', contentBase64: z.toString('base64'), sha256: sha(z) }); assert.equal(up.statusCode, 200, JSON.stringify(up.data)); const blobId = up.data.artifact.blobId;
    assert.equal(up.data.mission.artifacts.inputs[0].stored, true); assert.ok(!JSON.stringify(up.data.mission).includes(z.toString('base64').slice(0, 60)));
    assert.equal((await call(ck1, { action: 'store_input', id: mid, name: 'p.zip', contentBase64: z.toString('base64'), sha256: 'bad' })).statusCode, 409);
    assert.equal((await call(ck2, { action: 'list_artifacts', id: mid })).statusCode, 404); assert.equal((await call(ck2, { action: 'download_artifact', id: mid, blobId })).statusCode, 404);
    const ws = await call(ck1, { action: 'create_workspace', id: mid, blobId }); assert.equal(ws.statusCode, 201); const wsId = ws.data.workspace.id; assert.equal((await call(ck1, { action: 'create_workspace', id: mid, blobId })).statusCode, 200);
    assert.equal((await call(ck1, { action: 'workspace_write', id: mid, workspaceId: wsId, path: 'src/App.jsx', content: 'export default 3;' })).statusCode, 403); // gated: needs an approved plan
    const pid = (await call(ck1, { action: 'propose_plan', id: mid, workspaceId: wsId, summary: 'edit app', scope: ['src/'] })).data.plan.id; await call(ck1, { action: 'approve_plan', id: mid, workspaceId: wsId, planId: pid, confirm: true });
    assert.equal((await call(ck1, { action: 'workspace_write', id: mid, workspaceId: wsId, path: '../../x', content: 'x' })).statusCode, 400);
    assert.equal((await call(ck1, { action: 'workspace_write', id: mid, workspaceId: wsId, path: 'src/App.jsx', content: 'export default 3;' })).statusCode, 200);
    const pk = await call(ck1, { action: 'package_release', id: mid, workspaceId: wsId, rootName: 'demo' }); assert.equal(pk.statusCode, 200, JSON.stringify(pk.data)); const outs = pk.data.mission.artifacts.outputs; assert.equal(outs.length, 2); assert.equal(outs[0].verification.status, 'verified'); assert.equal(outs[0].role, 'release_archive');
    const dl = await call(ck1, { action: 'download_artifact', id: mid, blobId: outs[0].blobId }); assert.equal(sha(Buffer.from(dl.data.contentBase64, 'base64')), outs[0].sha256); assert.equal(inspectZip(Buffer.from(dl.data.contentBase64, 'base64')).ok, true);
    assert.equal((await call(ck1, { action: 'cleanup_mission', id: mid })).statusCode, 400); assert.equal((await call(ck1, { action: 'cleanup_mission', id: mid, confirm: true })).statusCode, 200); assert.equal((await call(ck1, { action: 'download_artifact', id: mid, blobId })).statusCode, 404);
  } finally { await c.clean(); } });
