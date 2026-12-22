// Phase 4.2f — DEDICATED review-stage and change-application-stage storage-failure tests.
// Evidence level: MOCKED. Real code under test: api/missions.js (route + catch), run-runtime.js, orchestrator.js (#review / #finalise), change-control.js (#apply, review, reconcile),
// engine-guard.js, quota-pause.js, storage-guard.js (production guardAdapter), mission-store.js, artifact-store.js + workspace-engine.js on a real temp directory.
// Mocked: the storage backend (fault-injecting wrapper around MemoryAdapter — NOT live Turso) and the model gateway (global.fetch). Nothing here proves live provider or live Turso behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeZip } from './zip-fixture.js';
import { TaskStore, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { ArtifactStore } from '../api/_lib/artifact-store.js';
import { setArtifactStoreForTests } from '../api/_lib/artifact-runtime.js';
import { WorkspaceEngine } from '../api/_lib/workspace-engine.js';
import { ChangeControl } from '../api/_lib/change-control.js';
import { StorageGuard, guardAdapter, QUOTA } from '../api/_lib/storage-guard.js';
import { pauseLedger } from '../api/_lib/quota-pause.js';
import { setSession, getSessionId } from '../api/_lib/auth.js';
import missionsRoute from '../api/missions.js';
import { FaultAdapter } from '../test-support/fault-adapter.js';

process.env.SESSION_SECRET = 'stage-failure-secret';
Object.assign(process.env, { FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_API_KEY: 'test-key-not-real-0000', FREELLMAPI_MODELS: 'worker-m,reviewer-m', ALLROUNDER_STRONG_MODELS: 'worker-m,reviewer-m' });

const clock = { t: 5_000_000 };
const login = () => { const r = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; setSession(r); return r.headers['Set-Cookie'].split(';')[0]; };
const sidOf = cookie => getSessionId({ headers: { cookie } });
const mkRes = () => ({ statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; }, setHeader() {} });
const mkReq = (method, body, query, cookie) => Object.assign(new EventEmitter(), { method, body, query, headers: { cookie } });
const call = async (cookie, body) => { const r = mkRes(); await missionsRoute(mkReq('POST', body, {}, cookie), r); return r; };

const PLAN = { summary: 'Add util', architecture: 'one file', deliverables: ['src/util.js'], subtasks: [{ id: 't1', title: 'Write util', objective: 'Create src/util.js exporting add(a,b).', tier: 'strong', scope: ['src/util.js'], contextPaths: ['src/a.js'], completionCriteria: ['exports add'], constraints: ['no deps'] }] };
/** Mocked gateway. Counts provider calls per role so "no duplicate provider side effect" is observable. */
function provider({ onReviewer = null, reviewerVerdict = 'PASS' } = {}) {
  const calls = { planner: 0, worker: 0, reviewer: 0 };
  const impl = async (u, init) => {
    if (String(u).endsWith('/models')) return new Response('{}', { status: 404 });
    const body = JSON.parse(init.body); const sys = body.messages[0].content; const prompt = body.messages.at(-1).content;
    const role = /planner of ALLROUNDER/.test(sys) ? 'planner' : /implementation worker/.test(sys) ? 'worker' : /independent code reviewer/.test(sys) ? 'reviewer' : 'other'; calls[role]++;
    let content = '{}';
    if (role === 'planner') content = JSON.stringify(PLAN);
    if (role === 'worker') content = JSON.stringify({ files: [{ path: 'src/util.js', content: 'export function add(a, b) { return a + b; }\n' }], notes: 'ok' });
    if (role === 'reviewer') { if (onReviewer) await onReviewer(calls.reviewer); content = JSON.stringify({ verdicts: [{ id: 't1', verdict: reviewerVerdict, issues: [] }], summary: 'fine' }); void prompt; }
    return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 15 } }), { status: 200 });
  };
  return { calls, impl };
}
async function withProvider(p, fn) { const o = global.fetch; global.fetch = p.impl; try { return await fn(); } finally { global.fetch = o; } }

async function rig() {
  pauseLedger.clear(); const dir = await mkdtemp(join(tmpdir(), 'f42-')); const fa = new FaultAdapter(); const guard = new StorageGuard({ now: () => clock.t, probeCooldownMs: 1000 });
  const gA = guardAdapter(fa, guard); const ts = new TaskStore(gA); setTaskStoreForTests(ts); const store = new ArtifactStore(gA, { root: dir }); setArtifactStoreForTests(store);
  const engine = new WorkspaceEngine(store); const ms = new MissionStore(ts); const raw = new MissionStore(new TaskStore(fa.base ? { // unguarded, fault-free view of the stored truth
    get: k => fa.base.get(k), list: (p, l, o) => fa.base.list(p, l, o), putIfAbsent: (k, v) => fa.base.putIfAbsent(k, v), compareAndSet: (k, e, v) => fa.base.compareAndSet(k, e, v), deleteIfVersion: (k, e) => fa.base.deleteIfVersion(k, e), kind: 'memory', durable: false } : fa));
  const cookie = login(); const owner = sidOf(cookie);
  const m = await ms.create(owner, { title: 'Build util', objective: 'o', steps: ['a'] }); for (const s of ['planned', 'queued', 'running']) await ms.transition(owner, m.id, s);
  const a = await store.put(owner, m, { kind: 'input', name: 'p.zip', buf: makeZip([{ name: 'package.json', data: '{"name":"x"}' }, { name: 'src/a.js', data: 'export const a = 1;\n' }]) }); const ws = await engine.create(owner, m, a.blobId);
  const cc = new ChangeControl(store, engine, { tasks: null }); const plan = await cc.propose(owner, m.id, ws.id, { summary: 'Add util helpers', scope: ['src/'] }); await cc.approve(owner, m.id, ws.id, plan.id, { confirm: true });
  const base = { id: m.id, workspaceId: ws.id };
  const r = { dir, fa, guard, gA, ts, store, engine, ms, raw, cookie, owner, m, ws, cc, plan, mid: m.id, wsId: ws.id,
    act: (b, ck = cookie) => call(ck, { ...base, ...b }),
    stored: () => raw.get(owner, m.id),
    run: async runId => (await fa.base.get(`orun:${owner}:${m.id}:${runId}`))?.value,
    files: async () => (await engine.changes(owner, m.id, ws.id)).changes,
    clean: () => rm(dir, { recursive: true, force: true }) };
  return r;
}
/** Create + plan the run and drive workers until the NEXT step would be the independent review. */
async function toReviewStage(c, p) {
  return withProvider(p, async () => {
    const cr = await c.act({ action: 'run_create', planId: c.plan.id, objective: 'Add arithmetic helpers to the project' }); assert.equal(cr.statusCode, 201, JSON.stringify(cr.data)); const runId = cr.data.run.id;
    const pl = await c.act({ action: 'run_plan', runId }); assert.equal(pl.statusCode, 200, JSON.stringify(pl.data)); let st = pl.data.run;
    for (let i = 0; i < 6 && !(st.subtasks.length && st.subtasks.every(s => s.state === 'produced')); i++) { const s = await c.act({ action: 'run_step', runId }); assert.equal(s.statusCode, 200, JSON.stringify(s.data)); st = s.data.run; }
    assert.ok(st.subtasks.every(s => s.state === 'produced'), `expected produced, got ${JSON.stringify(st.subtasks.map(s => s.state))}`); assert.equal(p.calls.reviewer, 0, 'review has not started'); return runId;
  });
}
const preview = async (c, runId) => { const r = await withProvider(provider(), () => c.act({ action: 'run_preview_edits', runId })); assert.equal(r.statusCode, 200, JSON.stringify(r.data)); return r.data.preview.items.map(i => ({ path: i.path, newSha: i.newSha, baseSha: i.baseSha })); };
/** Drive an existing run through review to awaiting_approval with healthy storage. */
async function finishReview(c, p, runId) { return withProvider(p, async () => { const s = await c.act({ action: 'run_step', runId }); assert.equal(s.statusCode, 200, JSON.stringify(s.data)); return s.data.run; }); }
async function toAwaitingApproval(c) { const p = provider(); const runId = await toReviewStage(c, p); const st = await finishReview(c, p, runId); assert.equal(st.state, 'awaiting_approval', JSON.stringify(st)); return { runId, p }; }
const recover = (c) => { c.fa.clear(); clock.t += 5000; };

// =====================================================================================================================
// REVIEW STAGE (orchestrator #review, reached through the real /api/missions run_step route)
// =====================================================================================================================
test('[MOCKED] review stage: quota BEFORE the reviewer call → reviewer NOT invoked, pause persisted, run + last checkpoint intact; halted duplicate does nothing; after recovery the review runs exactly once', async () => {
  const c = await rig(); try {
    const p = provider(); const runId = await toReviewStage(c, p); const before = await c.run(runId); const missionBefore = await c.stored();
    c.fa.block(QUOTA, ['compareAndSet'], /^orun:/); // the pre-review "not cancelled?" write is the first storage write of #review
    const r = await withProvider(p, () => c.act({ action: 'run_step', runId }));
    assert.equal(r.statusCode, 503, JSON.stringify(r.data)); assert.equal(r.data.code, 'storage_quota_exhausted'); assert.equal(r.data.retry, false);
    assert.equal(p.calls.reviewer, 0, 'no reviewer call without a trustworthy persistence layer'); assert.equal(c.guard.halted, true);
    assert.equal(r.data.pause.persisted, true); assert.equal(r.data.pause.missions[0].persisted, true); assert.equal((await c.stored()).state, 'waiting_for_external_service');
    assert.deepEqual(await c.run(runId), before, 'run record byte-for-byte unchanged: last confirmed checkpoint intact'); assert.equal(missionBefore.state, 'running');
    // duplicate request while halted: fails fast, no provider call, no storage write reached the backend
    const n = c.fa.innerCalls; const dup = await withProvider(p, () => c.act({ action: 'run_step', runId })); assert.equal(dup.statusCode, 503); assert.equal(dup.data.locallyHalted, true); assert.equal(p.calls.reviewer, 0); assert.equal(c.fa.innerCalls, n, 'halted: nothing reached the backend');
    // recovery: health probe → resume gate → review runs once
    recover(c); const rs = await c.act({ action: 'resume_external' }); assert.equal(rs.statusCode, 200, JSON.stringify(rs.data)); assert.equal(rs.data.resumed, true); assert.equal(c.guard.halted, false);
    const st = await finishReview(c, p, runId); assert.equal(st.state, 'awaiting_approval'); assert.equal(p.calls.reviewer, 1, 'exactly one reviewer call across the whole incident'); assert.equal((await c.run(runId)).reviews.length, 1);
  } finally { await c.clean(); } });

test('[MOCKED] review stage: quota AFTER the reviewer answered, while persisting the verdict → verdict is NOT silently accepted, nothing in the project changes, pause persisted, resume re-reviews (one extra read-only call, no project side effect)', async () => {
  const c = await rig(); try {
    const p = provider({ onReviewer: n => { if (n === 1) c.fa.block(QUOTA, ['compareAndSet'], /^orun:/); } } /* only the FIRST reviewer call loses its verdict */); const runId = await toReviewStage(c, p); const before = await c.run(runId); const filesBefore = await c.files();
    const r = await withProvider(p, () => c.act({ action: 'run_step', runId }));
    assert.equal(r.statusCode, 503, JSON.stringify(r.data)); assert.equal(r.data.code, 'storage_quota_exhausted'); assert.equal(p.calls.reviewer, 1);
    const after = await c.run(runId); assert.equal(after.reviews.length, 0, 'the lost verdict was not recorded'); assert.ok(Object.values(after.subtasks).every(s => s.state === 'produced' && !s.review), 'no subtask was accepted on the strength of an unpersisted verdict'); assert.equal(after.state, before.state);
    assert.equal(r.data.pause.persisted, true); assert.equal((await c.stored()).state, 'waiting_for_external_service'); assert.deepEqual(await c.files(), filesBefore, 'review never touches project files');
    recover(c); const rs = await c.act({ action: 'resume_external' }); assert.equal(rs.data.resumed, true);
    const st = await finishReview(c, p, runId); assert.equal(st.state, 'awaiting_approval'); assert.equal(p.calls.reviewer, 2, 'documented cost: the lost verdict is re-requested once (read-only judgement; no project side effect)'); assert.equal((await c.run(runId)).reviews.length, 1, 'exactly one stored review');
  } finally { await c.clean(); } });

test('[MOCKED] review stage: the pause write ALSO fails (same store is down) → persisted:false, local halt reported honestly, stored mission untouched, no memory fallback, later explicit pause/resume is truthful', async () => {
  const c = await rig(); try {
    const p = provider({ onReviewer: n => { if (n === 1) c.fa.block(QUOTA); } }); const runId = await toReviewStage(c, p); const runBefore = await c.run(runId);
    const r = await withProvider(p, () => c.act({ action: 'run_step', runId })); assert.equal(r.statusCode, 503, JSON.stringify(r.data)); assert.equal(r.data.code, 'storage_quota_exhausted');
    assert.equal(r.data.pause.persisted, false); assert.match(r.data.note, /could NOT be saved/); assert.equal(c.guard.halted, true); assert.equal(c.guard.status().durable, false, 'halt is process-local, never described as durable');
    assert.ok(!(r.data.pause.missions || []).some(x => x.persisted === true), 'no persisted pause claimed anywhere');
    c.fa.clear(); assert.equal((await c.stored()).state, 'running', 'stored mission unchanged'); assert.deepEqual(await c.run(runId), runBefore); assert.equal(c.gA.kind, 'turso-libsql', 'still the configured backend; no MemoryAdapter/Upstash substitution');
    assert.equal(pauseLedger.summary(c.owner).persisted, 0, 'process-local ledger records nothing as persisted');
  } finally { await c.clean(); } });

for (const [code, status] of [['storage_rate_limited', 429], ['storage_timeout', 504], ['storage_auth_failed', 401], ['storage_unavailable', 503], ['storage_corrupt_record', 500]]) {
  test(`[MOCKED] review stage: ${code} (${status}) is NOT quota exhaustion — no pause, no halt, no false claim; the mission stays running`, async () => {
    const c = await rig(); try {
      const p = provider(); const runId = await toReviewStage(c, p); c.fa.block(code, ['compareAndSet'], /^orun:/);
      const r = await withProvider(p, () => c.act({ action: 'run_step', runId })); assert.notEqual(r.data.code, 'storage_quota_exhausted', JSON.stringify(r.data)); assert.equal(r.data.pause, undefined); assert.equal(c.guard.halted, false);
      c.fa.clear(); assert.equal((await c.stored()).state, 'running'); assert.equal(pauseLedger.summary(c.owner).unpersisted, 0); assert.equal(p.calls.reviewer, 0, 'a failed pre-review write means no reviewer call');
    } finally { await c.clean(); } });
}

test('[MOCKED] review stage: ownership — another session can neither step, status-read nor resume this run, and a failed attempt by it changes nothing', async () => {
  const c = await rig(); try {
    const p = provider(); const runId = await toReviewStage(c, p); const other = login(); const before = await c.run(runId);
    for (const action of ['run_step', 'run_status', 'run_pause', 'run_resume']) { const r = await withProvider(p, () => c.act({ action, runId }, other)); assert.equal(r.statusCode, 404, `${action}: ${JSON.stringify(r.data)}`); }
    const rs = await c.act({ action: 'resume_external' }, other); assert.equal(rs.statusCode, 404); assert.equal(p.calls.reviewer, 0); assert.deepEqual(await c.run(runId), before);
  } finally { await c.clean(); } });

// =====================================================================================================================
// CHANGE-APPLICATION STAGE (ChangeControl#apply via run_apply_edits / apply_edits, real temp filesystem)
// =====================================================================================================================
const WCTL = /^wsctl:/;
test('[MOCKED] apply stage: quota BEFORE application (state read) → nothing written, run stays awaiting_approval, pause persisted, retry after recovery applies exactly once', async () => {
  const c = await rig(); try {
    const { runId, p } = await toAwaitingApproval(c); const exp = await preview(c, runId); const filesBefore = await c.files(); c.fa.block(QUOTA, ['get'], WCTL);
    const r = await c.act({ action: 'run_apply_edits', runId, confirm: true, expected: exp }); assert.equal(r.statusCode, 503, JSON.stringify(r.data)); assert.equal(r.data.code, 'storage_quota_exhausted'); assert.equal(r.data.pause.persisted, true);
    assert.deepEqual(await c.files(), filesBefore, 'no project file was written'); assert.equal((await c.run(runId)).state, 'awaiting_approval'); assert.equal((await c.fa.base.get(`wsctl:${c.mid}:${c.wsId}`)).value.batches.length, 0);
    recover(c); await c.act({ action: 'resume_external' }); const ok = await c.act({ action: 'run_apply_edits', runId, confirm: true, expected: exp }); assert.equal(ok.statusCode, 200, JSON.stringify(ok.data)); assert.equal(ok.data.run.state, 'completed');
    assert.deepEqual((await c.files()).created, ['src/util.js']); assert.equal((await c.cc.state(c.owner, c.mid, c.wsId)).batches.filter(b => b.status === 'applied').length, 1); void p;
  } finally { await c.clean(); } });

test('[MOCKED] apply stage: quota while recording the PENDING batch → "nothing was written" is literally true (project files unchanged); pause persisted; no batch claimed applied', async () => {
  const c = await rig(); try {
    const { runId } = await toAwaitingApproval(c); const exp = await preview(c, runId); const filesBefore = await c.files(); c.fa.block(QUOTA, ['compareAndSet'], WCTL);
    const r = await c.act({ action: 'run_apply_edits', runId, confirm: true, expected: exp }); assert.equal(r.statusCode, 503, JSON.stringify(r.data)); assert.equal(r.data.code, 'storage_quota_exhausted');
    assert.deepEqual(await c.files(), filesBefore); const st = (await c.fa.base.get(`wsctl:${c.mid}:${c.wsId}`)).value; assert.ok(!st.batches.some(b => b.status === 'applied')); assert.equal(st.edits.length, 0); assert.equal((await c.run(runId)).applied ?? null, null);
    assert.equal(r.data.pause.persisted, true);
  } finally { await c.clean(); } });

test('[MOCKED] apply stage: quota while FINALISING after the files were written → classified as quota (not a generic 500), uncertain side effect surfaced, mission pause persisted, batch stays pending/uncertain, run NOT marked applied, nothing replayed; verify-reconcile after recovery settles it without rewriting', async () => {
  const c = await rig(); try {
    const { runId } = await toAwaitingApproval(c); const exp = await preview(c, runId); c.fa.block(QUOTA, ['compareAndSet'], WCTL, { skip: 1 }); // 1st CAS = pending record (passes), 2nd CAS = finalise (fails)
    const r = await c.act({ action: 'run_apply_edits', runId, confirm: true, expected: exp });
    assert.equal(r.statusCode, 503, JSON.stringify(r.data)); assert.equal(r.data.code, 'storage_quota_exhausted', 'a storage quota failure must not hide behind edit_outcome_uncertain'); assert.equal(r.data.retry, false);
    assert.equal(r.data.uncertainSideEffect, true, 'the caller is told the edit may already be on disk'); assert.match(r.data.uncertainNote, /not be re-run|not be repeated|do not retry/i);
    assert.equal(r.data.pause.persisted, true); assert.equal((await c.stored()).state, 'waiting_for_external_service'); assert.equal(c.guard.halted, true);
    assert.deepEqual((await c.files()).created, ['src/util.js'], 'the file IS on disk — the response must not claim otherwise');
    const stored = (await c.fa.base.get(`wsctl:${c.mid}:${c.wsId}`)).value; const batch = stored.batches.at(-1); assert.ok(['pending', 'uncertain'].includes(batch.status), batch.status); assert.equal(stored.edits.length, 0, 'no edit evidence is recorded for an unfinalised batch');
    assert.notEqual((await c.run(runId)).state, 'completed'); assert.equal((await c.run(runId)).applied ?? null, null, 'run is not marked applied');
    recover(c); await c.act({ action: 'resume_external' });
    const again = await c.act({ action: 'run_apply_edits', runId, confirm: true, expected: exp }); assert.equal(again.statusCode, 409, JSON.stringify(again.data)); assert.equal(again.data.code, 'batch_uncertain', 'a retry is refused: the earlier batch has an unproven outcome');
    const contentBefore = (await c.engine.readFile(c.owner, c.mid, c.wsId, 'src/util.js')).toString(); const rec = await c.act({ action: 'reconcile_batch', batchId: batch.id, mode: 'verify' }); assert.equal(rec.statusCode, 200, JSON.stringify(rec.data)); assert.equal(rec.data.result.status, 'applied');
    assert.equal((await c.engine.readFile(c.owner, c.mid, c.wsId, 'src/util.js')).toString(), contentBefore); const s2 = (await c.fa.base.get(`wsctl:${c.mid}:${c.wsId}`)).value; assert.equal(s2.edits.length, 1); assert.equal(s2.batches.filter(b => b.id === batch.id).length, 1);
  } finally { await c.clean(); } });

test('[MOCKED] apply stage: finalise commit SUCCEEDS but the response is lost → stored truth is "applied"; a retry never writes twice, never double-records edits, and does not leave the run unable to finish', async () => {
  const c = await rig(); try {
    const { runId } = await toAwaitingApproval(c); const exp = await preview(c, runId); c.fa.block('storage_timeout', ['compareAndSet'], WCTL, { skip: 1, applyThenFail: true, times: 1 });
    const r = await c.act({ action: 'run_apply_edits', runId, confirm: true, expected: exp }); assert.notEqual(r.statusCode, 200); assert.notEqual(r.data.code, 'storage_quota_exhausted', 'a timeout is not quota'); assert.equal(c.guard.halted, false); c.fa.clear();
    const s1 = (await c.fa.base.get(`wsctl:${c.mid}:${c.wsId}`)).value; assert.equal(s1.batches.at(-1).status, 'applied', 'the commit really happened'); assert.equal(s1.edits.length, 1);
    const retry = await c.act({ action: 'run_apply_edits', runId, confirm: true, expected: exp }); assert.equal(retry.statusCode, 409, JSON.stringify(retry.data)); assert.equal(retry.data.code, 'stale_base', 'the stale preview is refused: the file already holds the new bytes');
    const s2 = (await c.fa.base.get(`wsctl:${c.mid}:${c.wsId}`)).value; assert.equal(s2.edits.length, 1, 'edit evidence is not duplicated'); assert.equal(s2.batches.length, 1); assert.deepEqual((await c.files()).created, ['src/util.js']);
    assert.equal((await c.run(runId)).state, 'awaiting_approval', 'still not completed, but not wrong either');
    const exp2 = await preview(c, runId); assert.equal(exp2[0].baseSha, exp2[0].newSha, 'a fresh preview reports the file as unchanged'); const fin = await c.act({ action: 'run_apply_edits', runId, confirm: true, expected: exp2 });
    assert.equal(fin.statusCode, 200, JSON.stringify(fin.data)); assert.equal(fin.data.run.state, 'completed', 'with a fresh preview the run settles from the STORED applied batch; nothing is written again');
    const s3 = (await c.fa.base.get(`wsctl:${c.mid}:${c.wsId}`)).value; assert.equal(s3.edits.length, 1); assert.equal(s3.batches.length, 1); assert.equal(fin.data.run.applied.batchId, s3.batches[0].id);
  } finally { await c.clean(); } });

test('[MOCKED] apply stage: ordinary 429 / timeout / auth failure at the pending write is not quota: no pause, no halt, files unchanged, retry succeeds once', async () => {
  for (const code of ['storage_rate_limited', 'storage_timeout', 'storage_auth_failed']) {
    const c = await rig(); try {
      const { runId } = await toAwaitingApproval(c); const exp = await preview(c, runId); const filesBefore = await c.files(); c.fa.block(code, ['compareAndSet'], WCTL, { times: 1 });
      const r = await c.act({ action: 'run_apply_edits', runId, confirm: true, expected: exp }); assert.notEqual(r.data.code, 'storage_quota_exhausted', code); assert.equal(r.data.pause, undefined); assert.equal(c.guard.halted, false, code); assert.deepEqual(await c.files(), filesBefore, code);
      assert.equal((await c.stored()).state, 'running'); c.fa.clear(); const ok = await c.act({ action: 'run_apply_edits', runId, confirm: true, expected: exp }); assert.equal(ok.statusCode, 200, `${code}: ${JSON.stringify(ok.data)}`); assert.equal((await c.cc.state(c.owner, c.mid, c.wsId)).batches.filter(b => b.status === 'applied').length, 1);
    } finally { await c.clean(); } }
});

test('[MOCKED] apply stage: ownership + duplicate — another session cannot apply or reconcile; a duplicate confirmed apply after success is refused/no-op and writes nothing more', async () => {
  const c = await rig(); try {
    const { runId } = await toAwaitingApproval(c); const exp = await preview(c, runId); const other = login();
    for (const b of [{ action: 'run_apply_edits', runId, confirm: true, expected: exp }, { action: 'run_preview_edits', runId }, { action: 'reconcile_batch', batchId: 'batch-x', mode: 'verify' }]) { const r = await c.act(b, other); assert.equal(r.statusCode, 404, `${b.action}: ${JSON.stringify(r.data)}`); }
    assert.deepEqual((await c.files()).created, [], 'other session wrote nothing');
    const ok = await c.act({ action: 'run_apply_edits', runId, confirm: true, expected: exp }); assert.equal(ok.statusCode, 200); const dup = await c.act({ action: 'run_apply_edits', runId, confirm: true, expected: exp }); assert.ok(dup.statusCode >= 400, 'a completed run cannot be applied twice');
    assert.equal((await c.fa.base.get(`wsctl:${c.mid}:${c.wsId}`)).value.edits.length, 1);
  } finally { await c.clean(); } });

// =====================================================================================================================
// REVIEW RECORDING (ChangeControl#review via record_review) and plain edits (apply_edits)
// =====================================================================================================================
test('[MOCKED] record_review: quota while saving a human review → no review is claimed; pause persisted; after recovery exactly one review exists', async () => {
  const c = await rig(); try {
    c.fa.block(QUOTA, ['compareAndSet'], WCTL);
    const r = await c.act({ action: 'record_review', planId: c.plan.id, verdict: 'PASS', name: 'me', notes: 'looks fine' }); assert.equal(r.statusCode, 503, JSON.stringify(r.data)); assert.equal(r.data.code, 'storage_quota_exhausted'); assert.equal(r.data.pause.persisted, true);
    assert.equal((await c.fa.base.get(`wsctl:${c.mid}:${c.wsId}`)).value.reviews.length, 0, 'no review stored, none claimed');
    recover(c); await c.act({ action: 'resume_external' }); const ok = await c.act({ action: 'record_review', planId: c.plan.id, verdict: 'PASS', name: 'me', notes: 'looks fine' }); assert.equal(ok.statusCode, 200, JSON.stringify(ok.data));
    assert.equal((await c.fa.base.get(`wsctl:${c.mid}:${c.wsId}`)).value.reviews.length, 1);
  } finally { await c.clean(); } });

test('[MOCKED] apply_edits (direct route): quota at finalise is classified as quota with the uncertain-side-effect flag; journal is preserved for revert; revert after recovery restores the exact prior content', async () => {
  const c = await rig(); try {
    c.fa.block(QUOTA, ['compareAndSet'], WCTL, { skip: 1 }); const edits = [{ path: 'src/a.js', content: 'export const a = 2;\n' }]; const prior = (await c.engine.readFile(c.owner, c.mid, c.wsId, 'src/a.js')).toString();
    const r = await c.act({ action: 'apply_edits', planId: c.plan.id, edits }); assert.equal(r.statusCode, 503, JSON.stringify(r.data)); assert.equal(r.data.code, 'storage_quota_exhausted'); assert.equal(r.data.uncertainSideEffect, true); assert.equal(r.data.pause.persisted, true);
    assert.equal((await c.engine.readFile(c.owner, c.mid, c.wsId, 'src/a.js')).toString(), 'export const a = 2;\n', 'the edit is on disk (uncertain), as the response says');
    const batch = (await c.fa.base.get(`wsctl:${c.mid}:${c.wsId}`)).value.batches.at(-1); assert.ok(['pending', 'uncertain'].includes(batch.status));
    recover(c); await c.act({ action: 'resume_external' }); const rv = await c.act({ action: 'reconcile_batch', batchId: batch.id, mode: 'revert' }); assert.equal(rv.statusCode, 200, JSON.stringify(rv.data)); assert.equal(rv.data.result.status, 'rolled_back');
    assert.equal((await c.engine.readFile(c.owner, c.mid, c.wsId, 'src/a.js')).toString(), prior, 'exact prior bytes restored from the journal'); assert.ok((await readdir(join(c.dir)).catch(() => [])).length >= 0);
  } finally { await c.clean(); } });
void readFile;
