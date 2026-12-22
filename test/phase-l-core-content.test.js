// 3.9L: server-verifiable provenance for CORE-generated file content (preview -> reviewed checksums -> apply). MOCKED task records, real temp filesystem.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeZip } from './zip-fixture.js';
import { TaskStore, MemoryAdapter, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { ArtifactStore } from '../api/_lib/artifact-store.js';
import { setArtifactStoreForTests } from '../api/_lib/artifact-runtime.js';
import { WorkspaceEngine } from '../api/_lib/workspace-engine.js';
import { ChangeControl, SANDBOX_STATUS, userId } from '../api/_lib/change-control.js';
import { buildPlanFromTask } from '../api/_lib/plan-bridge.js';
import { ReleasePackager } from '../api/_lib/release-packager.js';
import { artifactRole, artifactMime, artifactLabel } from '../src/lib/mission-client.js';
import { setSession } from '../api/_lib/auth.js';
import missionsRoute from '../api/missions.js';
const sha = b => createHash('sha256').update(b).digest('hex');
const zip = () => makeZip([{ name: 'package.json', data: '{"scripts":{"test":"x"}}' }, { name: 'src/a.js', data: 'a' }, { name: 'src/b.js', data: 'b' }, { name: 'docs/r.md', data: '# r' }]);
const V = (...st) => st.map((status, i) => ({ agent: `a${i}`, status }));
async function mkTask(ts, owner, over = {}) { const t = { id: `task-${Math.random().toString(36).slice(2)}`, request: 'r', category: 'code', risk: 'low', agents: ['planning', 'coding'], plan: [], state: 'completed', budget: {}, approvals: [], warnings: [], history: [], createdAt: Date.now(), explanation: 'x', results: [], verification: V('PASS'), routing: { mode: 'auto' }, ...over }; const r = await ts.a.putIfAbsent(`task:${t.id}`, { owner, task: t }); assert.ok(r.ok); return t; }
async function setup() { const dir = await mkdtemp(join(tmpdir(), 'cc-')); const ad = new MemoryAdapter(), ts = new TaskStore(ad); setTaskStoreForTests(ts); const ms = new MissionStore(ts), store = new ArtifactStore(ad, { root: dir }); setArtifactStoreForTests(store); const engine = new WorkspaceEngine(store); const m = await ms.create('s1', { title: 't' }); const a = await store.put('s1', m, { kind: 'input', name: 'p.zip', buf: zip() }); const ws = await engine.create('s1', m, a.blobId);
  const tasks = { async resolve(owner, mid, taskId) { const mm = await ms.get(owner, mid); if (!mm.linkedTasks.some(l => l.taskId === taskId)) throw Object.assign(new Error('not linked'), { code: 'task_not_linked', status: 403 }); const t = await ts.getTask(owner, taskId); if (!t) throw Object.assign(new Error('nf'), { code: 'task_not_found', status: 404 }); return { id: t.id, state: t.state, agents: t.agents, routing: t.routing, request: t.request, evidenceKind: t.state === 'completed' ? (t.verification.some(v => v.status === 'FAIL') ? 'blocked' : t.verification.length && t.verification.every(v => v.status === 'PASS') ? 'core_verified' : 'core_unverified') : null, task: t }; } };
  return { dir, ts, ms, m, store, engine, ws, tasks, cc: new ChangeControl(store, engine, { tasks }), link: async t => ms.linkTask('s1', m.id, t.id), clean: () => rm(dir, { recursive: true, force: true }) }; }
const approved = async (c, scope = ['src/'], extra = {}) => { const p = await c.cc.propose('s1', c.m.id, c.ws.id, { summary: 'Edit src', scope, ...extra }); return c.cc.approve('s1', c.m.id, c.ws.id, p.id, { confirm: true }); };
const E = (path, content) => [{ path, content }];

const codingTask = (c, changes, over = {}) => c.ts.a && mkTask(c.ts, 's1', { routing: { mode: 'auto', model: 'm-writer', providerId: 'p1' }, results: [{ agent: 'coding', status: 'ok', value: { changes } }], ...over }).then(async t => { await c.link(t); return t; });
const exp = it => ({ path: it.path, newSha: it.newSha, baseSha: it.baseSha });

test('preview extracts content from the SERVER task record only; apply needs the reviewed checksums; provenance is recorded and labelled accurately', async () => {
  const c = await setup(); try { const p = await approved(c); const t = await codingTask(c, [{ file: 'src/a.js', summary: 's', content: 'export const a = 2;\n' }, { file: 'src/new.js', summary: 'n', content: 'export {};\n' }]);
    const pv = await c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id); assert.equal(pv.items.length, 2); assert.equal(pv.source.model, 'm-writer'); assert.deepEqual(pv.items.map(i => i.action).sort(), ['create', 'modify']); assert.match(pv.provenance.doesNotProve, /Correctness/);
    assert.equal(sha(await c.engine.readFile('s1', c.m.id, c.ws.id, 'src/a.js')), pv.items.find(i => i.path === 'src/a.js').baseSha); // preview wrote nothing
    const r = await c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, pv.items.map(exp)); assert.equal(r.edits.length, 2); for (const ed of r.edits) { assert.equal(ed.actor.kind, 'user'); assert.equal(ed.sourceTaskVerified, true); assert.equal(ed.provenance.kind, 'server_task_record'); assert.equal(ed.provenance.contentSha256, ed.sha256); assert.equal(ed.provenance.taskId, t.id); }
    assert.equal((await c.engine.readFile('s1', c.m.id, c.ws.id, 'src/a.js')).toString(), 'export const a = 2;\n');
    const ev = await c.cc.evidence('s1', c.m.id, c.ws.id); assert.equal(ev.provenanceSummary.server_task_record, 2); assert.equal(ev.kind, 'unreviewed'); // provenance is NOT verification
    assert.equal((await c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, pv.items.map(i => ({ path: i.path, newSha: i.newSha, baseSha: sha(Buffer.from(i.path === 'src/a.js' ? 'export const a = 2;\n' : 'export {};\n')) })))).duplicate, true); // identical retry is a no-op
  } finally { await c.clean(); } });

test('adversarial: forged checksum, stale base, out-of-scope, diff-only, secrets, redaction marker, duplicates, sensitive paths are all refused', async () => {
  const c = await setup(); try { const p = await approved(c, ['src/a.js', 'src/new.js', 'src/r.js']);
    const t = await codingTask(c, [{ file: 'src/a.js', summary: 's', content: 'ok\n' }, { file: 'src/b.js', summary: 'outside scope', content: 'b' }, { file: 'src/new.js', summary: 'diff only', diff: '+x' }, { file: '.env', summary: 'p', content: 'A=1' }, { file: 'src/a.js', summary: 'dup', content: 'again' }, { file: 'src/new.js', summary: 'k', content: 'const k = "sk-' + 'a'.repeat(40) + '";' }, { file: '../evil.js', summary: 'x', content: 'x' }, { file: 'src/r.js', summary: 'r', content: 'x = "[REDACTED]"' }]);
    const pv = await c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id); assert.deepEqual(pv.items.map(i => i.path), ['src/a.js']); const reasons = Object.fromEntries(pv.rejected.map(r => [r.path, r.reason]));
    assert.equal(reasons['src/b.js'], 'out_of_scope'); assert.equal(reasons['.env'], 'protected_path'); assert.ok(pv.rejected.some(r => r.reason === 'duplicate_path')); assert.ok(pv.rejected.some(r => r.reason === 'diff_only_not_applied')); assert.ok(pv.rejected.some(r => r.reason === 'credential_like_content')); assert.ok(pv.rejected.some(r => r.reason === 'contains_redaction_marker'));
    const it = pv.items[0]; const good = exp(it);
    await assert.rejects(c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, [{ ...good, newSha: 'f'.repeat(64) }]), x => x.code === 'content_mismatch');
    await assert.rejects(c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, [{ path: 'src/b.js', newSha: sha('b'), baseSha: null }]), x => x.code === 'not_in_task_output');
    await assert.rejects(c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, [{ ...good, baseSha: 'e'.repeat(64) }]), x => x.code === 'stale_base');
    await assert.rejects(c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, []), x => x.code === 'invalid_edits');
    assert.equal((await c.engine.readFile('s1', c.m.id, c.ws.id, 'src/a.js')).toString(), 'a'); // nothing was written by any refusal
    const r = await c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, [good]); assert.equal(r.edits.length, 1);
  } finally { await c.clean(); } });

test('gates: unapproved plan, unlinked/foreign/incomplete/failed-verification tasks, other session; a post-preview file change makes apply stale', async () => {
  const c = await setup(); try { const prop = await c.cc.propose('s1', c.m.id, c.ws.id, { summary: 'Edit src', scope: ['src/'] }); const t = await codingTask(c, [{ file: 'src/a.js', summary: 's', content: 'v2' }]);
    await assert.rejects(c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, prop.id, t.id), x => x.code === 'plan_not_approved'); await assert.rejects(c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, prop.id, t.id, [{ path: 'src/a.js', newSha: sha('v2'), baseSha: sha('a') }]), x => x.code === 'plan_not_approved');
    const p = await c.cc.approve('s1', c.m.id, c.ws.id, prop.id, { confirm: true });
    const unlinked = await mkTask(c.ts, 's1', { results: [{ agent: 'coding', status: 'ok', value: { changes: [{ file: 'src/a.js', content: 'x' }] } }] }); await assert.rejects(c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, unlinked.id), x => x.code === 'task_not_linked');
    const foreign = await mkTask(c.ts, 'other-session', { results: [{ agent: 'coding', status: 'ok', value: { changes: [{ file: 'src/a.js', content: 'x' }] } }] }); await assert.rejects(c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, foreign.id), x => ['task_not_linked', 'task_not_found'].includes(x.code));
    const running = await codingTask(c, [{ file: 'src/a.js', content: 'x' }], { state: 'running' }); await assert.rejects(c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, running.id), x => x.code === 'task_not_complete');
    const failed = await codingTask(c, [{ file: 'src/a.js', content: 'x' }], { verification: V('FAIL') }); await assert.rejects(c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, failed.id), x => x.code === 'task_verification_failed');
    const nocode = await mkTask(c.ts, 's1', { results: [{ agent: 'planning', status: 'ok', value: {} }] }); await c.link(nocode); await assert.rejects(c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, nocode.id), x => x.code === 'no_coding_output');
    const pv = await c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id); await c.cc.applyEdits('s1', c.m.id, c.ws.id, p.id, E('src/a.js', 'changed meanwhile'));
    await assert.rejects(c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, pv.items.map(exp)), x => x.code === 'stale_base');
    await assert.rejects(c.cc.previewCoreEdits('s2', c.m.id, c.ws.id, p.id, t.id)); // another session cannot reach this mission/workspace
  } finally { await c.clean(); } });

test('a CORE task that authored applied content cannot independently review it (author-task independence still holds)', async () => {
  const c = await setup(); try { const p = await approved(c); const t = await codingTask(c, [{ file: 'src/a.js', content: 'v2' }]); const pv = await c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id); await c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, pv.items.map(exp));
    await assert.rejects(c.cc.review('s1', c.m.id, c.ws.id, p.id, { reviewerTaskId: t.id }), x => x.code === 'not_independent');
  } finally { await c.clean(); } });
