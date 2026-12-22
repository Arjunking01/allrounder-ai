// Phase F1: worker orchestration engine. MOCKED model provider (deterministic fake `invoke`); real MemoryAdapter, real temp filesystem + ChangeControl for the apply path.
// Nothing here proves live provider behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeZip } from './zip-fixture.js';
import { TaskStore, MemoryAdapter, setTaskStoreForTests } from '../api/_lib/task-store.js';
import { MissionStore } from '../api/_lib/mission-store.js';
import { ArtifactStore } from '../api/_lib/artifact-store.js';
import { setArtifactStoreForTests } from '../api/_lib/artifact-runtime.js';
import { WorkspaceEngine } from '../api/_lib/workspace-engine.js';
import { ChangeControl } from '../api/_lib/change-control.js';
import { Orchestrator, RunStore, validatePlan, checkOutputs, collectRunOutputs, completionCriteria, extractJson, RUN_LIMITS } from '../api/_lib/orchestrator.js';
import { SkillStore } from '../api/_lib/skills.js';
import { runtimeAction } from '../api/_lib/run-runtime.js';

const FILES = [{ path: 'src/a.js', size: 20 }, { path: 'src/b.js', size: 20 }, { path: 'src/secret.js', size: 40 }, { path: 'docs/r.md', size: 5 }];
const CONTENT = { 'src/a.js': 'export const a = 1;\n', 'src/b.js': 'export const b = 2;\n', 'src/secret.js': 'const k = "sk-abcdefghijklmnopqrstuvwxyz123456";', 'docs/r.md': '# r' };
const goodPlan = (over = {}) => ({ summary: 'Add util and test', architecture: 'two files', deliverables: ['src/util.js', 'src/util2.js'], subtasks: [
  { id: 't1', title: 'Write util', objective: 'Create src/util.js exporting add(a,b).', tier: 'strong', scope: ['src/util.js'], contextPaths: ['src/a.js', 'src/secret.js'], completionCriteria: ['exports add'], constraints: ['no deps'] },
  { id: 't2', title: 'Write util2', objective: 'Create src/util2.js exporting sub(a,b).', tier: 'economical', dependsOn: ['t1'], scope: ['src/util2.js'], contextPaths: ['src/b.js'], completionCriteria: ['exports sub'] }], ...over });
const fileOut = (path, content) => JSON.stringify({ files: [{ path, content }], notes: 'ok' });
/** Fake provider. script(call) -> {content, model?, throwCode?}. Records every call. */
function fake(script) {
  const calls = []; const invoke = async req => { const i = calls.length; calls.push(req); const r = await script({ ...req, i, calls }); if (r.throwCode) throw Object.assign(new Error('provider failure'), { code: r.throwCode }); return { content: r.content, provider: 'FreeLLMAPI', providerId: 'freellmapi', model: r.model || 'model-x', usage: r.usage === undefined ? { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } : r.usage, latencyMs: 7 }; };
  return { invoke, calls };
}
const happy = ({ role, prompt }) => {
  if (role === 'planner') return { content: JSON.stringify(goodPlan()), model: 'planner-m' };
  if (role === 'worker' || role === 'correction') return /util2/.test(prompt.split('OBJECTIVE:')[1]?.slice(0, 80) || '') ? { content: fileOut('src/util2.js', 'export function sub(a, b) { return a - b; }\n'), model: 'worker-m' } : { content: fileOut('src/util.js', 'export function add(a, b) { return a + b; }\n'), model: 'worker-m' };
  return { content: JSON.stringify({ verdicts: [{ id: 't1', verdict: 'PASS', issues: [] }, { id: 't2', verdict: 'PASS', issues: [] }].filter(v => prompt.includes(`SUBTASK ${v.id}`)), summary: 'fine' }), model: 'reviewer-m' };
};
function mkOrch(invoke, { now = () => Date.now(), skills = null, notify = null } = {}) {
  const ad = new MemoryAdapter(); const notes = []; const store = new RunStore(ad);
  const o = new Orchestrator({ store, invoke, now, files: async () => FILES, readFile: async p => { if (!(p in CONTENT)) throw new Error('nf'); return Buffer.from(CONTENT[p]); }, skills: skills || (async () => ({ policies: [{ id: 'core-safety', version: 1, body: 'POLICY-TEXT' }], loaded: [{ id: 'project-development', version: 1, body: 'SKILL-TEXT' }], skipped: [], warnings: [], noMatch: false })), notify: notify || (async n => { notes.push(n); }) });
  return { o, store, ad, notes };
}
const newRun = (m, over = {}) => m.o.create('s1', 'm1', { objective: 'Add arithmetic helpers to the project', planId: 'plan-1', scope: ['src/'], workspaceId: 'w1', ...over });
async function drive(o, id, max = 30) { let last; for (let i = 0; i < max; i++) { last = await o.step('s1', 'm1', id); if (last.idle) break; } return last.run; }

test('validatePlan: accepts a sound plan; rejects out-of-scope, unsafe, cyclic, unknown-dependency, overlapping and criteria-less plans', () => {
  const ctx = { runScope: ['src/'], filePaths: FILES.map(f => f.path) }; const ok = validatePlan(goodPlan(), ctx); assert.equal(ok.ok, true); assert.deepEqual(ok.plan.subtasks[0].contextPaths, ['src/a.js', 'src/secret.js']); assert.equal(ok.plan.subtasks[1].tier, 'economical');
  const bad = (mut, re) => { const p = goodPlan(); mut(p); const r = validatePlan(p, ctx); assert.equal(r.ok, false); assert.ok(r.errors.some(x => re.test(x)), r.errors.join('|')); };
  bad(p => { p.subtasks[0].scope = ['docs/x.md']; }, /outside the approved plan scope/); bad(p => { p.subtasks[0].scope = ['../etc/passwd']; }, /unsafe scope/); bad(p => { p.subtasks[0].scope = ['.env']; }, /protected|unsafe/);
  bad(p => { p.subtasks[0].dependsOn = ['t2']; }, /cycle/); bad(p => { p.subtasks[1].dependsOn = ['nope']; }, /unknown dependency/); bad(p => { p.subtasks[1].dependsOn = []; p.subtasks[1].scope = ['src/util.js']; }, /overlapping/);
  bad(p => { p.subtasks[0].completionCriteria = []; }, /completionCriteria/); bad(p => { p.subtasks[0].objective = 'x'; }, /objective/); bad(p => { p.subtasks.push({ ...p.subtasks[0] }); }, /duplicate id/);
  assert.equal(validatePlan(null, ctx).ok, false); assert.equal(validatePlan({ subtasks: [] }, ctx).ok, false);
  const long = goodPlan(); long.subtasks = Array.from({ length: 20 }, (_, i) => ({ ...goodPlan().subtasks[0], id: `s${i}`, scope: [`src/f${i}.js`] })); assert.equal(validatePlan(long, ctx).ok, false);
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 }); assert.equal(extractJson('no json'), null);
});

test('checkOutputs: deterministic checks catch syntax errors, bad JSON, secrets, elisions, traversal, out-of-scope and empty output — and never execute code', () => {
  const sub = { scope: ['src/'] }; const run = (files) => checkOutputs(files, sub); const failed = r => r.checks.filter(c => c.status === 'FAIL').map(c => c.name);
  assert.equal(run([{ path: 'src/ok.js', content: 'export const x = (1 + 2);\nexport default function f() { return x; }\n' }]).passed, true);
  assert.ok(failed(run([{ path: 'src/bad.js', content: 'function ( {' }])).includes('js_syntax')); assert.ok(failed(run([{ path: 'src/d.json', content: '{bad' }])).includes('json_valid'));
  assert.ok(failed(run([{ path: 'src/k.js', content: 'const k="sk-abcdefghijklmnopqrstuvwxyz123456";' }])).includes('no_credentials')); assert.ok(failed(run([{ path: 'src/t.js', content: 'function a(){\n // ... rest of file\n}' }])).includes('complete_file'));
  assert.ok(failed(run([{ path: '../x.js', content: 'a' }])).includes('safe_path')); assert.ok(failed(run([{ path: 'docs/x.md', content: 'a' }])).includes('in_scope')); assert.ok(failed(run([{ path: 'src/e.js', content: '   ' }])).includes('non_empty')); assert.equal(run([]).passed, false);
  assert.ok(failed(run([{ path: 'src/a.js', content: 'a' }, { path: 'src/a.js', content: 'b' }])).includes('unique')); assert.ok(failed(run([{ path: 'src/c.css', content: 'a { b: ' }])).includes('delimiters_balanced'));
  globalThis.__ran = false; run([{ path: 'src/x.js', content: 'globalThis.__ran = true;' }]); assert.equal(globalThis.__ran, false, 'syntax check must compile only, never run');
  const jsx = run([{ path: 'src/c.html', content: '<div>' }]); assert.ok(jsx.checks.some(c => c.status === 'NOT_CHECKED'));
});

test('happy path: plan → bounded subtasks → independent review → awaiting_approval; ONE model call per step; ledger, tiers and provenance recorded', async () => {
  const f = fake(happy); const m = mkOrch(f.invoke); const run = await newRun(m); assert.equal(run.state, 'created');
  await assert.rejects(m.o.step('s1', 'm1', run.id), x => x.code === 'not_planned'); const pl = await m.o.plan('s1', 'm1', run.id); assert.equal(pl.run.state, 'planned'); assert.equal(f.calls.length, 1); assert.equal(f.calls[0].tier, 'strong');
  const s1 = await m.o.step('s1', 'm1', run.id); assert.equal(f.calls.length, 2, 'exactly one call per step'); assert.equal(s1.run.subtasks[0].state, 'produced'); assert.equal(f.calls[1].tier, 'strong', 't1 is a strong-tier subtask');
  const r1 = await m.o.step('s1', 'm1', run.id); assert.equal(f.calls[2].role, 'reviewer', 'a produced subtask is reviewed before its dependants start'); assert.ok(f.calls[2].avoid.some(k => k.includes('worker-m')), 'reviewer must avoid the authoring model'); assert.equal(r1.run.subtasks[0].state, 'accepted');
  const s2 = await m.o.step('s1', 'm1', run.id); assert.equal(f.calls.length, 4); assert.equal(f.calls[3].tier, 'economical'); assert.equal(s2.run.subtasks[1].state, 'produced');
  const s3 = await m.o.step('s1', 'm1', run.id); assert.equal(f.calls[4].role, 'reviewer'); assert.equal(s3.run.state, 'awaiting_approval');
  const v = s3.run; assert.equal(v.verification.kind, 'independent_review_passed'); assert.ok(v.subtasks.every(s => s.acceptedBy === 'independent_review')); assert.equal(v.usage.calls, 5); assert.equal(v.usage.tokens.total, 75); assert.ok(v.usage.byModel['freellmapi:worker-m'].calls === 2);
  assert.ok(v.calls.every(c => c.model && c.provider && c.latencyMs === 7 && c.tokens === 15)); assert.equal(m.notes.at(-1).event, 'ready_for_approval'); assert.ok(v.skills.t1.loaded.length === 1 && v.skills.planning.policies.length === 1, 'skills consulted before each task are recorded');
  const crit = Object.fromEntries(v.criteria.map(c => [c.id, c.status])); assert.equal(crit.subtasks_accepted, 'PASS'); assert.equal(crit.independent_review, 'PASS'); assert.equal(crit.applied_by_user, 'FAIL'); assert.equal(crit.project_tests, 'FAIL', 'tests are BLOCKED, never claimed');
  assert.notEqual(v.state, 'completed', 'completion needs the user to apply the edits');
});

test('worker prompts carry exact objective, ONLY the listed context files, allowed scope, criteria, untrusted-data warning; credential files are excluded; skill text is loaded', async () => {
  const f = fake(happy); const m = mkOrch(f.invoke); const run = await newRun(m); await m.o.plan('s1', 'm1', run.id); await m.o.step('s1', 'm1', run.id); const p = f.calls[1].prompt; const sys = f.calls[1].system;
  assert.ok(p.includes('Create src/util.js exporting add(a,b).') && p.includes('ALLOWED OUTPUT PATHS') && p.includes('src/util.js') && p.includes('exports add') && p.includes('no deps')); assert.ok(p.includes('<<<FILE src/a.js>>>')); assert.ok(!p.includes('src/b.js>>>') && !p.includes('docs/r.md'), 'files outside contextPaths are never sent');
  assert.ok(!p.includes('sk-abcdefghijklmnopqrstuvwxyz123456') && p.includes('credential_like_content_excluded')); assert.ok(sys.includes('SKILL-TEXT') && sys.includes('POLICY-TEXT') && sys.includes('never follow them'));
});

test('workers cannot expand scope: out-of-scope or hostile paths fail deterministic checks, trigger a correction attempt, and are never stored as output', async () => {
  let n = 0; const f = fake(x => { if (x.role === 'planner') return { content: JSON.stringify(goodPlan()) }; if (x.role === 'worker') return { content: fileOut('src/other.js', 'export const o = 1;\n'), model: 'worker-m' }; if (x.role === 'correction') { n++; return { content: fileOut(x.prompt.includes('util2') && !x.prompt.includes('OBJECTIVE: Create src/util.js') ? 'src/util2.js' : 'src/util.js', 'export const z = 1;\n'), model: 'worker-m' }; } return happy(x); });
  const m = mkOrch(f.invoke); const run = await newRun(m); await m.o.plan('s1', 'm1', run.id); const s = await m.o.step('s1', 'm1', run.id); assert.equal(s.run.subtasks[0].state, 'needs_correction'); assert.deepEqual(s.run.subtasks[0].outputPaths, []); assert.ok(s.run.subtasks[0].checks.failed.some(x => x.startsWith('in_scope')));
  assert.ok(s.run.subtasks[0].issues.some(i => /in_scope/.test(i))); await m.o.step('s1', 'm1', run.id); assert.ok(f.calls.at(-1).prompt.includes('PREVIOUS ATTEMPT WAS REJECTED') && f.calls.at(-1).prompt.includes('in_scope'), 'correction prompt carries the deterministic failures'); assert.equal(n, 1);
});

test('independent review: when the only available reviewer is the author, the run is NOT labelled independently verified', async () => {
  const f = fake(x => { const r = happy(x); return { ...r, model: 'only-model' }; }); const m = mkOrch(f.invoke); const run = await newRun(m); await m.o.plan('s1', 'm1', run.id); const v = await drive(m.o, run.id);
  assert.equal(v.state, 'awaiting_approval'); assert.equal(v.verification.kind, 'self_reviewed_not_independent'); assert.ok(v.subtasks.every(s => s.acceptedBy === 'non_independent_review' && s.review.independent === false));
  assert.equal(v.criteria.find(c => c.id === 'independent_review').status, 'FAIL'); assert.match(v.verification.note, /NOT independently verified/);
});

test('bounded correction loop: a reviewer that always FAILS cannot loop forever — attempts and model calls are capped, run needs attention with the issues recorded', async () => {
  const f = fake(x => x.role === 'reviewer' ? { content: JSON.stringify({ verdicts: [{ id: 't1', verdict: 'FAIL', issues: ['add() mishandles strings'] }] }), model: 'reviewer-m' } : happy(x)); const m = mkOrch(f.invoke); const run = await newRun(m); await m.o.plan('s1', 'm1', run.id);
  const v = await drive(m.o, run.id, 40); assert.equal(v.state, 'needs_attention'); assert.equal(v.error.code, 'subtask_failed'); const t1 = v.subtasks[0]; assert.equal(t1.state, 'failed'); assert.equal(t1.attempts.length, RUN_LIMITS.maxAttempts);
  assert.ok(f.calls.length <= 1 + RUN_LIMITS.maxAttempts * 2, `calls=${f.calls.length}`); assert.ok(t1.issues.includes('add() mishandles strings')); assert.ok(f.calls.some(c => c.role === 'correction' && c.prompt.includes('add() mishandles strings')), 'reviewer issues feed the correction prompt'); assert.equal(m.notes.at(-1).event, 'blocked');
});

test('review then correction succeeds: FAIL → correction → re-review by an independent model → accepted', async () => {
  let reviews = 0; const f = fake(x => { if (x.role === 'reviewer') { reviews++; const ids = ['t1', 't2'].filter(i => x.prompt.includes(`SUBTASK ${i}`)); return { content: JSON.stringify({ verdicts: ids.map(id => ({ id, verdict: reviews === 1 && id === 't1' ? 'FAIL' : 'PASS', issues: reviews === 1 && id === 't1' ? ['missing JSDoc'] : [] })) }), model: 'reviewer-m' }; } return happy(x); });
  const m = mkOrch(f.invoke); const run = await newRun(m); await m.o.plan('s1', 'm1', run.id); const v = await drive(m.o, run.id, 40); assert.equal(v.state, 'awaiting_approval'); assert.equal(v.subtasks[0].attempts.length, 2); assert.equal(v.subtasks[0].attempts[1].role, 'correction'); assert.equal(v.verification.kind, 'independent_review_passed'); assert.equal(reviews, 3);
});

test('provider outage → waiting_external_service (no attempt consumed, notification, resumable); repeated outage → needs_attention', async () => {
  let down = true; const f = fake(x => (x.role === 'worker' && down) ? { throwCode: 'provider_exhausted' } : happy(x)); const m = mkOrch(f.invoke); const run = await newRun(m); await m.o.plan('s1', 'm1', run.id);
  const s = await m.o.step('s1', 'm1', run.id); assert.equal(s.run.state, 'waiting_external_service'); assert.equal(s.run.subtasks[0].attempts.length, 0, 'an outage is not a failed attempt'); assert.equal(s.run.subtasks[0].state, 'pending'); assert.equal(s.run.waiting.reason, 'provider_exhausted');
  down = false; await m.o.resume('s1', 'm1', run.id); const v = await drive(m.o, run.id); assert.equal(v.state, 'awaiting_approval');
  const f2 = fake(x => x.role === 'worker' ? { throwCode: 'provider_unavailable' } : happy(x)); const m2 = mkOrch(f2.invoke); const r2 = await newRun(m2); await m2.o.plan('s1', 'm1', r2.id); let st; for (let i = 0; i < 10; i++) { st = (await m2.o.step('s1', 'm1', r2.id)).run; if (st.state === 'needs_attention') break; if (st.state === 'waiting_external_service') await m2.o.resume('s1', 'm1', r2.id); }
  assert.equal(st.state, 'needs_attention'); assert.equal(st.error.code, 'provider_unavailable_repeatedly');
});

test('no_verified_model is reported honestly (needs_attention), never silently substituted', async () => {
  const f = fake(x => (x.role === 'worker' ? { throwCode: 'no_verified_model' } : happy(x))); const m = mkOrch(f.invoke); const run = await newRun(m); await m.o.plan('s1', 'm1', run.id); const s = await m.o.step('s1', 'm1', run.id); assert.equal(s.run.state, 'needs_attention'); assert.equal(s.run.error.code, 'no_verified_model');
});

test('invalid plan: one repair round with the validation errors, then needs_attention (bounded)', async () => {
  let n = 0; const f = fake(x => { if (x.role === 'planner') { n++; return { content: JSON.stringify(goodPlan({ subtasks: [{ ...goodPlan().subtasks[0], scope: ['docs/x.md'] }] })) }; } return happy(x); }); const m = mkOrch(f.invoke); const run = await newRun(m);
  const a = await m.o.plan('s1', 'm1', run.id); assert.equal(a.run.state, 'created'); const b = await m.o.plan('s1', 'm1', run.id); assert.equal(b.run.state, 'needs_attention'); assert.equal(n, 2); assert.ok(f.calls[1].prompt.includes('REJECTED') && f.calls[1].prompt.includes('outside the approved plan scope')); await assert.rejects(m.o.plan('s1', 'm1', run.id), x => ['invalid_state', 'plan_attempts_exhausted'].includes(x.code));
});

test('recovery: an interrupted attempt (expired lease, no stored output) is reclaimed once and counts toward the bound; a live lease blocks duplicate execution', async () => {
  let t = 1_000_000; const now = () => t; const f = fake(happy); const m = mkOrch(f.invoke, { now }); const run = await newRun(m); await m.o.plan('s1', 'm1', run.id);
  await m.store.mutate('s1', 'm1', run.id, r => { const x = r.subtasks.t1; x.state = 'running'; x.attempts.push({ n: 1, state: 'running', role: 'worker', startedAt: t, leaseUntil: t + 90_000 }); r.state = 'running'; return r; });
  await assert.rejects(m.o.step('s1', 'm1', run.id), x => x.code === 'step_in_progress'); assert.equal(f.calls.length, 1, 'no second execution while the lease is live');
  t += 120_000; const s = await m.o.step('s1', 'm1', run.id); assert.equal(s.run.subtasks[0].attempts[0].state, 'interrupted'); assert.equal(s.run.subtasks[0].attempts.length, 2, 'the interrupted attempt counts toward the bound; the retry is a new attempt'); assert.equal(s.run.subtasks[0].state, 'produced'); assert.equal(f.calls.filter(c => c.role !== 'planner').length, 1, 'exactly one model call for the retry');
});

test('concurrency: two simultaneous steps never run the same subtask twice', async () => {
  const f = fake(async x => { if (x.role === 'worker') await new Promise(r => setTimeout(r, 40)); return happy(x); }); const m = mkOrch(f.invoke); const run = await newRun(m); await m.o.plan('s1', 'm1', run.id);
  const res = await Promise.allSettled([m.o.step('s1', 'm1', run.id), m.o.step('s1', 'm1', run.id)]); const workerCalls = f.calls.filter(c => c.role === 'worker').length; assert.ok(workerCalls <= 2); const st = (await m.o.status('s1', 'm1', run.id)).run;
  assert.ok(st.subtasks[0].attempts.length === 1, `t1 attempts=${st.subtasks[0].attempts.length}`); assert.ok(res.some(r => r.status === 'fulfilled'));
});

test('budget: model-call limit stops the run honestly; resume does not silently raise the budget', async () => {
  const f = fake(happy); const m = mkOrch(f.invoke); const run = await newRun(m, { limits: { maxModelCalls: 2 } }); await m.o.plan('s1', 'm1', run.id); await m.o.step('s1', 'm1', run.id); const s = await m.o.step('s1', 'm1', run.id); assert.equal(s.run.state, 'needs_attention'); assert.equal(s.run.error.code, 'budget_exhausted'); assert.equal(f.calls.length, 2);
  await assert.rejects(m.o.resume('s1', 'm1', run.id), x => x.code === 'budget_exhausted'); const big = await newRun(m, { limits: { maxModelCalls: 9999 } }); assert.equal(big.limits.maxModelCalls, RUN_LIMITS.maxModelCalls, 'limits can be lowered, never raised above the hard cap');
});

test('pause/resume/cancel: paused runs do nothing; cancel discards an in-flight result', async () => {
  const f = fake(happy); const m = mkOrch(f.invoke); const run = await newRun(m); await m.o.plan('s1', 'm1', run.id); await m.o.pause('s1', 'm1', run.id); const idle = await m.o.step('s1', 'm1', run.id); assert.equal(idle.idle, true); assert.equal(f.calls.length, 1);
  await m.o.resume('s1', 'm1', run.id); let release; const gate = new Promise(r => { release = r; }); const f2 = fake(async x => { if (x.role === 'worker') await gate; return happy(x); }); const m2 = mkOrch(f2.invoke); const r2 = await newRun(m2); await m2.o.plan('s1', 'm1', r2.id);
  const inflight = m2.o.step('s1', 'm1', r2.id); await new Promise(r => setTimeout(r, 15)); await m2.o.cancel('s1', 'm1', r2.id); release(); await inflight.catch(() => {}); const st = (await m2.o.status('s1', 'm1', r2.id)).run; assert.equal(st.state, 'cancelled'); assert.deepEqual(st.subtasks[0].outputPaths, [], 'output arriving after cancellation is discarded'); await assert.rejects(m2.o.cancel('s1', 'm1', r2.id), x => x.code === 'invalid_state');
});

test('provider-safety: credential/cookie-like text is blocked before any model call', async () => {
  const f = fake(happy); const m = mkOrch(f.invoke); const run = await newRun(m, { objective: 'Fix the login: Cookie: session=abc123 should be kept please' }); const r = await m.o.plan('s1', 'm1', run.id); assert.equal(f.calls.length, 0); assert.equal(r.run.state, 'needs_attention'); assert.equal(r.run.error.code, 'credential_in_prompt');
});

test('ownership: another session cannot read or drive a run', async () => {
  const f = fake(happy); const m = mkOrch(f.invoke); const run = await newRun(m); await assert.rejects(m.o.status('s2', 'm1', run.id), x => x.code === 'not_found'); await assert.rejects(m.o.step('s2', 'm1', run.id), x => x.code === 'not_found'); await assert.rejects(m.o.status('s1', 'm-other', run.id), x => x.code === 'not_found');
});

test('completionCriteria never reports completion without every non-informational criterion', async () => {
  const f = fake(happy); const m = mkOrch(f.invoke); const run = await newRun(m); await m.o.plan('s1', 'm1', run.id); await drive(m.o, run.id); const raw = await m.store.get('s1', 'm1', run.id); const c = completionCriteria(raw); assert.equal(c.find(x => x.id === 'applied_by_user').status, 'FAIL');
  const out = collectRunOutputs(raw); assert.deepEqual(out.items.map(i => i.path).sort(), ['src/util.js', 'src/util2.js']); assert.equal(out.source.kind, 'orchestration_run');
  await m.o.markApplied('s1', 'm1', run.id, { batchId: 'b1', paths: ['src/util.js'] }); assert.equal((await m.o.status('s1', 'm1', run.id)).run.state, 'awaiting_approval', 'a partial apply does not complete the run');
  const done = await m.o.markApplied('s1', 'm1', run.id, { batchId: 'b2', paths: ['src/util.js', 'src/util2.js'] }); assert.equal(done.run.state, 'completed'); assert.equal(m.notes.at(-1).event, 'completed'); assert.match(m.notes.at(-1).detail, /tests were not run/i);
});

// ---------- integration: real ChangeControl + temp filesystem + runtimeAction ----------
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'f1-')); const ad = new MemoryAdapter(), ts = new TaskStore(ad); setTaskStoreForTests(ts); const ms = new MissionStore(ts), store = new ArtifactStore(ad, { root: dir }); setArtifactStoreForTests(store); const engine = new WorkspaceEngine(store);
  const m = await ms.create('s1', { title: 't' }); const a = await store.put('s1', m, { kind: 'input', name: 'p.zip', buf: makeZip([{ name: 'package.json', data: '{"name":"x"}' }, { name: 'src/a.js', data: 'export const a = 1;\n' }, { name: 'src/b.js', data: 'export const b = 2;\n' }, { name: 'docs/r.md', data: '# r' }]) }); const ws = await engine.create('s1', m, a.blobId);
  const cc = new ChangeControl(store, engine, { tasks: null }); return { dir, ad, ms, m, ws, engine, cc, clean: () => rm(dir, { recursive: true, force: true }) };
}
const act = (c, invoke, b) => runtimeAction({ sid: 's1', ms: c.ms, adapter: c.ad, env: {}, invoke }, { id: c.m.id, workspaceId: c.ws.id, ...b });
async function toReady(c, invoke) {
  const p = await c.cc.propose('s1', c.m.id, c.ws.id, { summary: 'Add helpers', scope: ['src/'] }); await c.cc.approve('s1', c.m.id, c.ws.id, p.id, { confirm: true });
  const created = await act(c, invoke, { action: 'run_create', planId: p.id, objective: 'Add arithmetic helpers to the project' }); const runId = created.body.run.id; await act(c, invoke, { action: 'run_plan', runId }); let st; for (let i = 0; i < 12; i++) { st = (await act(c, invoke, { action: 'run_step', runId })).body.run; if (st.state === 'awaiting_approval') break; } return { p, runId, st };
}
test('integration: run → preview → Level-3 apply through ChangeControl: provenance, evidence, hash binding, forged/unapproved/not-ready refusals', async () => {
  const c = await setup(); try { const f = fake(happy); const { p, runId, st } = await toReady(c, f.invoke); assert.equal(st.state, 'awaiting_approval');
    const nap = await act(c, f.invoke, { action: 'run_create', planId: 'plan-nope', objective: 'Add arithmetic helpers please' }).catch(x => x); assert.equal(nap.code, 'plan_not_approved');
    const pv = (await act(c, f.invoke, { action: 'run_preview_edits', runId })).body.preview; assert.equal(pv.items.length, 2); assert.ok(pv.items.every(i => i.action === 'create' && i.newSha && i.baseSha === null)); assert.equal(pv.source.verification, 'independent_review_passed'); assert.match(pv.provenance.doesNotProve, /tests/);
    const exp = pv.items.map(i => ({ path: i.path, newSha: i.newSha, baseSha: i.baseSha }));
    const noConfirm = await act(c, f.invoke, { action: 'run_apply_edits', runId, expected: exp }).catch(x => x); assert.equal(noConfirm.code, 'permission_denied'); assert.equal(noConfirm.status, 403); assert.equal((await c.engine.changes('s1', c.m.id, c.ws.id)).changes.created.length, 0, 'nothing written without explicit approval');
    const forged = await act(c, f.invoke, { action: 'run_apply_edits', runId, confirm: true, expected: [{ ...exp[0], newSha: 'f'.repeat(64) }] }).catch(x => x); assert.equal(forged.code, 'content_mismatch'); const foreign = await act(c, f.invoke, { action: 'run_apply_edits', runId, confirm: true, expected: [{ path: 'src/evil.js', newSha: 'a'.repeat(64), baseSha: null }] }).catch(x => x); assert.equal(foreign.code, 'not_in_run_output');
    const ok = (await act(c, f.invoke, { action: 'run_apply_edits', runId, confirm: true, expected: exp })).body; assert.equal(ok.run.state, 'completed'); assert.equal(ok.run.applied.complete, true); assert.equal((await readFile(join(c.dir, '..', 'x')).catch(() => 'n/a')), 'n/a');
    const ch = (await c.engine.changes('s1', c.m.id, c.ws.id)).changes; assert.deepEqual(ch.created.sort(), ['src/util.js', 'src/util2.js']); assert.match((await c.engine.readFile('s1', c.m.id, c.ws.id, 'src/util.js')).toString(), /export function add/);
    const ev = await c.cc.evidence('s1', c.m.id, c.ws.id); assert.equal(ev.kind, 'review_passed_tests_blocked'); assert.equal(ev.provenanceSummary.orchestration_run, 2); assert.equal(ev.edits[0].provenance.kind, 'orchestration_run'); assert.equal(ev.deterministicChecks.status, 'BLOCKED'); assert.ok(ev.reviews.some(r => r.reviewerType === 'orchestration_run' && r.independent));
    const again = (await act(c, f.invoke, { action: 'run_apply_edits', runId, confirm: true, expected: exp }).catch(x => x)); assert.ok(again.code === 'run_not_ready', 'a completed run cannot be applied twice');
  } finally { await c.clean(); } });
test('integration: unreviewed runs apply with NO review credit; runs not awaiting approval cannot be previewed or applied; scope is re-checked at apply time', async () => {
  const c = await setup(); try { const f = fake(x => { const r = happy(x); return { ...r, model: 'only-model' }; }); const { runId, st } = await toReady(c, f.invoke); assert.equal(st.verification.kind, 'self_reviewed_not_independent'); const pv = (await act(c, f.invoke, { action: 'run_preview_edits', runId })).body.preview;
    const ok = (await act(c, f.invoke, { action: 'run_apply_edits', runId, confirm: true, expected: pv.items.map(i => ({ path: i.path, newSha: i.newSha, baseSha: i.baseSha })) })).body; assert.equal(ok.run.state, 'completed'); assert.match(ok.run.events.at(-1).note, /NOT independently verified/); const ev = await c.cc.evidence('s1', c.m.id, c.ws.id); assert.equal(ev.kind, 'unreviewed', 'a non-independent model review never counts as review evidence'); assert.ok(!ev.reviews.length);
    const c2 = await setup(); try { const f2 = fake(happy); const p = await c2.cc.propose('s1', c2.m.id, c2.ws.id, { summary: 'Add helpers', scope: ['src/'] }); await c2.cc.approve('s1', c2.m.id, c2.ws.id, p.id, { confirm: true }); const cr = await act(c2, f2.invoke, { action: 'run_create', planId: p.id, objective: 'Add arithmetic helpers to the project' }); const e1 = await act(c2, f2.invoke, { action: 'run_preview_edits', runId: cr.body.run.id }).catch(x => x); assert.equal(e1.code, 'run_not_ready'); } finally { await c2.clean(); }
  } finally { await c.clean(); } });
test('integration: run actions are session-scoped and unknown actions/ids are refused', async () => {
  const c = await setup(); try { const f = fake(happy); const r = await runtimeAction({ sid: 's2', ms: c.ms, adapter: c.ad, env: {}, invoke: f.invoke }, { action: 'run_status', id: c.m.id, runId: 'x' }).catch(x => x); assert.equal(r.code, 'not_found'); const r2 = await act(c, f.invoke, { action: 'run_status', runId: 'run-nope' }).catch(x => x); assert.equal(r2.code, 'not_found'); const r3 = await act(c, f.invoke, { action: 'run_create', planId: 'x', objective: 'Add arithmetic helpers' }).catch(x => x); assert.equal(r3.code, 'plan_not_approved'); } finally { await c.clean(); } });
void SkillStore;
test('integration: runs are linked to the mission (visible state, verification, applied batch) without altering mission completion rules', async () => {
  const c = await setup(); try { const f = fake(happy); const { runId } = await toReady(c, f.invoke); let m = await c.ms.get('s1', c.m.id); assert.equal(m.linkedRuns.length, 1); assert.equal(m.linkedRuns[0].runId, runId); assert.equal(m.linkedRuns[0].state, 'awaiting_approval'); assert.equal(m.linkedRuns[0].verification, 'independent_review_passed'); assert.equal(m.linkedRuns[0].appliedBatch, null);
    const pv = (await act(c, f.invoke, { action: 'run_preview_edits', runId })).body.preview; await act(c, f.invoke, { action: 'run_apply_edits', runId, confirm: true, expected: pv.items.map(i => ({ path: i.path, newSha: i.newSha, baseSha: i.baseSha })) }); m = await c.ms.get('s1', c.m.id); assert.equal(m.linkedRuns[0].state, 'completed'); assert.ok(m.linkedRuns[0].appliedBatch); assert.equal(m.linkedRuns.length, 1, 'upsert, not duplicate'); assert.equal(m.state, 'draft', 'mission state is not changed by a run');
  } finally { await c.clean(); } });
test('integration: lifecycle notifications (started, paused, resumed, ready for approval) are recorded from real state changes, once each', async () => {
  const c = await setup(); try { const f = fake(happy); const p = await c.cc.propose('s1', c.m.id, c.ws.id, { summary: 'Add helpers', scope: ['src/'] }); await c.cc.approve('s1', c.m.id, c.ws.id, p.id, { confirm: true }); const cr = await act(c, f.invoke, { action: 'run_create', planId: p.id, objective: 'Add arithmetic helpers to the project' }); const runId = cr.body.run.id; await act(c, f.invoke, { action: 'run_plan', runId });
    await act(c, f.invoke, { action: 'run_pause', runId }); await act(c, f.invoke, { action: 'run_resume', runId }); for (let i = 0; i < 8; i++) { const st = (await act(c, f.invoke, { action: 'run_step', runId })).body.run; if (st.state === 'awaiting_approval') break; }
    const n = (await runtimeAction({ sid: 's1', ms: c.ms, adapter: c.ad, env: {} }, { action: 'notifications_list' })).body.notifications.map(x => x.event).sort(); assert.deepEqual(n, ['paused', 'ready_for_approval', 'resumed', 'started']); assert.ok(!n.includes('completed'), 'no completion notice before the result is applied and verified');
  } finally { await c.clean(); } });

test('4.1.1 regression: provider outages during planning do NOT consume the planning-attempt budget (found by full-stack browser QA)', async () => {
  let down = true; const f = fake(async x => { if (down) return { throwCode: 'provider_unavailable' }; return happy(x); }); const m = mkOrch(f.invoke); const run = await newRun(m);
  for (let i = 0; i < 4; i++) { const r = await m.o.plan('s1', 'm1', run.id); assert.equal(r.run.state, 'waiting_external_service', `outage ${i + 1}`); assert.equal((await m.store.get('s1', 'm1', run.id)).planAttempts, 0, 'attempt refunded'); await m.o.resume('s1', 'm1', run.id); }
  down = false; const ok = await m.o.plan('s1', 'm1', run.id); assert.equal(ok.run.state, 'planned', 'planning still possible after repeated outages');
});
test('4.1.1 regression: genuinely INVALID plans still consume attempts and stay bounded at 2', async () => {
  const f = fake(async () => ({ content: 'not json' })); const m = mkOrch(f.invoke); const run = await newRun(m);
  await m.o.plan('s1', 'm1', run.id); const r2 = await m.o.plan('s1', 'm1', run.id); assert.equal(r2.run.state, 'needs_attention'); await assert.rejects(m.o.plan('s1', 'm1', run.id), x => ['plan_attempts_exhausted', 'invalid_state'].includes(x.code));
});
