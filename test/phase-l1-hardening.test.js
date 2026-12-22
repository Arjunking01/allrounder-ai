// 3.9L.1: end-to-end hardening of CORE provenance + change control (MOCKED task records, real temp filesystem).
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

test('release manifest records provenance per edit (and null for user-entered edits); provenance is labelled as not correctness', async () => {
  const c = await setup(); try { const p = await approved(c, ['src/a.js', 'src/b.js']); const t = await codingTask(c, [{ file: 'src/a.js', content: 'A-core\n' }]); const pv = await c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id); await c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, pv.items.map(exp)); await c.cc.applyEdits('s1', c.m.id, c.ws.id, p.id, E('src/b.js', 'B-user'));
    await c.cc.review('s1', c.m.id, c.ws.id, p.id, { name: 'Alice', verdict: 'PASS' }); const ev = await c.cc.evidence('s1', c.m.id, c.ws.id); const r = await new ReleasePackager(c.store, c.engine).package('s1', c.m, c.ws.id, { evidence: ev });
    const mb = await c.store.read('s1', c.m.id, r.manifest.blobId); const man = JSON.parse(mb.buf.toString()); const a = man.evidence.edits.find(x => x.path === 'src/a.js'), b = man.evidence.edits.find(x => x.path === 'src/b.js');
    assert.equal(a.provenance.kind, 'server_task_record'); assert.equal(a.provenance.taskId, t.id); assert.equal(a.provenance.model, 'm-writer'); assert.equal(a.provenance.contentSha256, a.sha256); assert.equal(a.sourceTaskVerified, true); assert.equal(b.provenance, null); assert.equal(b.sourceTaskVerified, false);
    assert.deepEqual(man.evidence.provenanceSummary, { server_task_record: 1, user_entered_or_unverified: 1 }); assert.match(man.evidence.provenanceNote, /not evidence of correctness/); assert.equal(man.evidence.statuses.project_tests, 'BLOCKED');
  } finally { await c.clean(); } });

test('concurrent identical apply requests: exactly one batch is written; the others are duplicates/stale — never applied twice', async () => {
  const c = await setup(); try { const p = await approved(c); const t = await codingTask(c, [{ file: 'src/a.js', content: 'once\n' }]); const pv = await c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id);
    const rs = await Promise.allSettled([1, 2, 3, 4].map(() => c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, pv.items.map(exp)))); const okRs = rs.filter(r => r.status === 'fulfilled');
    assert.ok(okRs.length >= 1); assert.equal(okRs.filter(r => !r.value.duplicate).length, 1, 'only one real application'); for (const r of rs.filter(r => r.status === 'rejected')) assert.ok(['stale_base', 'conflict'].includes(r.reason.code), r.reason.code);
    const st = await c.cc.state('s1', c.m.id, c.ws.id); assert.equal(st.batches.length, 1); assert.equal(st.edits.length, 1); assert.equal((await c.engine.readFile('s1', c.m.id, c.ws.id, 'src/a.js')).toString(), 'once\n');
  } finally { await c.clean(); } });

test('an independent/human review goes STALE when CORE content changes a file afterwards; evidence downgrades accordingly', async () => {
  const c = await setup(); try { const p = await approved(c); await c.cc.applyEdits('s1', c.m.id, c.ws.id, p.id, E('src/a.js', 'v1')); await c.cc.review('s1', c.m.id, c.ws.id, p.id, { name: 'Alice', verdict: 'PASS' }); assert.equal((await c.cc.evidence('s1', c.m.id, c.ws.id)).kind, 'human_review_passed_tests_blocked');
    const t = await codingTask(c, [{ file: 'src/a.js', content: 'v2-core' }]); const pv = await c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id); await c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, pv.items.map(exp));
    const ev = await c.cc.evidence('s1', c.m.id, c.ws.id); assert.ok(ev.reviews.every(r => r.stale)); assert.notEqual(ev.kind, 'human_review_passed_tests_blocked'); assert.equal(ev.kind, 'unreviewed');
  } finally { await c.clean(); } });

test('forged fields in the reviewed list (content, actor, sourceTaskId, reviewer) are ignored: bytes come from the task record, actor is the session user', async () => {
  const c = await setup(); try { const p = await approved(c); const t = await codingTask(c, [{ file: 'src/a.js', content: 'honest\n' }]); const pv = await c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id);
    const forged = pv.items.map(i => ({ ...exp(i), content: 'EVIL\n', actor: { kind: 'core', id: 'admin' }, sourceTaskId: 'task-other', reviewer: 'CORE', provenance: { kind: 'forged' }, sourceTaskVerified: true }));
    const r = await c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t.id, forged); assert.equal((await c.engine.readFile('s1', c.m.id, c.ws.id, 'src/a.js')).toString(), 'honest\n'); const ed = r.edits[0]; assert.equal(ed.actor.kind, 'user'); assert.equal(ed.sourceTaskId, t.id); assert.equal(ed.provenance.kind, 'server_task_record'); assert.equal(ed.provenance.taskId, t.id);
  } finally { await c.clean(); } });

test('another session cannot apply or preview; an apply naming a different task than the one reviewed fails on checksum', async () => {
  const c = await setup(); try { const p = await approved(c); const t1 = await codingTask(c, [{ file: 'src/a.js', content: 'one\n' }]); const t2 = await codingTask(c, [{ file: 'src/a.js', content: 'two\n' }]); const pv = await c.cc.previewCoreEdits('s1', c.m.id, c.ws.id, p.id, t1.id);
    await assert.rejects(c.cc.applyCoreEdits('s2', c.m.id, c.ws.id, p.id, t1.id, pv.items.map(exp))); await assert.rejects(c.cc.applyCoreEdits('s1', c.m.id, c.ws.id, p.id, t2.id, pv.items.map(exp)), x => x.code === 'content_mismatch');
    assert.equal((await c.engine.readFile('s1', c.m.id, c.ws.id, 'src/a.js')).toString(), 'a');
  } finally { await c.clean(); } });
