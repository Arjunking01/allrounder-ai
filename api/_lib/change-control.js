// Phase D.4B/3.9K.2-3 — change control over a mission working copy: scoped plan -> explicit user approval -> journaled edits -> bound review -> evidence.
// Does NOT run project code (deterministic tests/builds are BLOCKED: no sandbox). Identity is NEVER taken from request bodies:
//  * user identity = signed-in session (hashed); * CORE identity = a CORE task record owned by this session AND linked to this mission.
// A model cannot approve its plan (approval needs the user's explicit confirm). Edits are always attributed to the signed-in user; a CORE task may only be cited as UNVERIFIED provenance.
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, rm, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { checkEntryName } from './zip-inspector.js';
import { isSensitiveName, SKIP_DIR } from './workspace-engine.js';
import { hasSecretContent } from './project-inventory.js';
import { redactDeep } from '../../src/lib/agents/guardian.js';
import { extractCoreContent, PROVENANCE_KIND } from './core-content.js';
const e = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const VERDICTS = new Set(['PASS', 'FAIL', 'CONFLICT', 'NOT TESTED']);
export const SANDBOX_STATUS = { status: 'BLOCKED', reason: 'No approved isolated execution sandbox exists. Uploaded project tests/builds are never run; static review only.' };
const sha = s => createHash('sha256').update(s).digest('hex');
export const userId = owner => `user:${sha(String(owner)).slice(0, 10)}`;
export function validateScope(scope) {
  if (!Array.isArray(scope) || !scope.length || scope.length > 100) throw e('invalid_scope', 'Scope must list 1–100 file paths or directory prefixes (ending in /).');
  return scope.map(s => { const raw = String(s); const dir = raw.endsWith('/'); const nm = checkEntryName(dir ? raw.slice(0, -1) : raw, 240); if (!nm.ok) throw e('invalid_scope', `Unsafe scope entry (${nm.reason}).`); if (isSensitiveName(nm.name) || SKIP_DIR.test(nm.name)) throw e('invalid_scope', 'Scope cannot include protected paths.'); return dir ? `${nm.name}/` : nm.name; });
}
const inScope = (scope, p) => scope.some(s => s.endsWith('/') ? p.startsWith(s) : p === s);
const locks = new Map(); // per-workspace in-process serialisation of edit batches
const serial = (k, fn) => { const prev = locks.get(k) || Promise.resolve(); const next = prev.catch(() => {}).then(fn); locks.set(k, next); return next.finally(() => { if (locks.get(k) === next) locks.delete(k); }); };
export class ChangeControl {
  /** tasks: { resolve(owner, missionId, taskId) -> {id,state,agents,routing,request,evidenceKind,models} | throws } supplied by the server from TaskStore + mission links. */
  constructor(store, engine, { tasks = null } = {}) { this.a = store.a; this.store = store; this.engine = engine; this.tasks = tasks; this.hooks = {}; }
  #key(mid, wsId) { return `wsctl:${mid}:${wsId}`; }
  async #load(owner, mid, wsId) { const r = await this.a.get(this.#key(mid, wsId)); if (r && r.value.owner !== owner) return null; return r; }
  async #mutate(owner, mid, wsId, fn) { for (let i = 0; i < 6; i++) { const r = await this.#load(owner, mid, wsId); const cur = r ? structuredClone(r.value) : { owner, missionId: mid, wsId, plans: [], edits: [], reviews: [], batches: [] }; const next = await fn(cur); next.batches ||= []; const w = r ? await this.a.compareAndSet(this.#key(mid, wsId), r.version, next) : await this.a.putIfAbsent(this.#key(mid, wsId), next); if (w.ok) return next; } throw e('conflict', 'Concurrent update; retry.', 409); }
  async #ready(owner, mid, wsId) { const st = await this.engine.state(owner, mid, wsId); if (st?.status !== 'ready') throw e('workspace_not_ready', 'Working copy is not ready.', 409); return st; }
  async state(owner, mid, wsId) { const r = await this.#load(owner, mid, wsId); const v = r ? r.value : { owner, missionId: mid, wsId, plans: [], edits: [], reviews: [] }; v.batches ||= []; return v; }
  /** Digest of the CURRENT workspace content: reviews are valid only for the digest they saw. */
  async digest(owner, mid, wsId) { const { files } = await this.engine.changes(owner, mid, wsId); return sha(files.map(f => `${f.path}:${f.sha256}`).join('\n')); }
  async propose(owner, mid, wsId, { summary, scope, steps = [], taskId = null, extra = null }) {
    await this.#ready(owner, mid, wsId); const sc = validateScope(scope); const text = String(summary || '').trim(); if (text.length < 3 || text.length > 2000) throw e('invalid_plan', 'Plan summary must be 3–2000 characters.');
    let proposer = { kind: 'user', id: userId(owner), taskId: null }; if (taskId) { if (!this.tasks) throw e('task_resolution_unavailable', 'Task verification unavailable.', 501); const t = await this.tasks.resolve(owner, mid, String(taskId)); proposer = { kind: 'core_task', id: `core:${t.id}`, taskId: t.id, agents: t.agents, routing: t.routing || null }; }
    const body = redactDeep({ summary: text, scope: sc, steps: (Array.isArray(steps) ? steps : []).slice(0, 30).map(x => String(x).slice(0, 300)), ...(extra ? { extra } : {}) }); const planHash = sha(JSON.stringify(body));
    if (taskId) { const ex = (await this.state(owner, mid, wsId)).plans.find(p => p.proposer?.taskId === proposer.taskId && p.planHash === planHash); if (ex) return { ...ex, duplicate: true }; }
    const out = await this.#mutate(owner, mid, wsId, s => { if (s.plans.filter(p => p.status === 'proposed').length >= 5) throw e('too_many_plans', 'Resolve existing proposed plans first.', 409); s.plans.push({ id: `plan-${planHash.slice(0, 10)}-${s.plans.length + 1}`, ...body, status: 'proposed', proposer, proposedBy: proposer.id, proposedAt: Date.now(), planHash }); return s; });
    return { ...out.plans.at(-1), duplicate: false };
  }
  /** Approval is the signed-in user's decision (`confirm === true` from an explicit UI action). Recorded with the session-derived identity. */
  async approve(owner, mid, wsId, planId, { confirm, reject = false }) {
    if (confirm !== true) throw e('confirmation_required', 'Approval needs explicit confirmation.');
    const out = await this.#mutate(owner, mid, wsId, s => { const p = s.plans.find(x => x.id === planId); if (!p) throw e('plan_not_found', 'Plan not found.', 404); if (p.status !== 'proposed') throw e('plan_not_pending', `Plan is already ${p.status}.`, 409); p.status = reject ? 'rejected' : 'approved'; p.decidedAt = Date.now(); p.decidedBy = userId(owner); return s; }); return out.plans.find(p => p.id === planId);
  }
  #journalDir(owner, mid, wsId) { return join(this.engine.wsRoot(owner, mid, wsId), 'journal'); }
  /** Journaled batch: prior contents are saved BEFORE any write; a failed batch is rolled back; an unprovable outcome becomes `uncertain` and blocks release until reconciled. Never blindly retried. */
  applyEdits(owner, mid, wsId, planId, edits, { sourceTaskId = null } = {}) { return serial(`${mid}:${wsId}`, () => this.#apply(owner, mid, wsId, planId, edits, sourceTaskId, null)); }
  async #apply(owner, mid, wsId, planId, edits, sourceTaskId, core) {
    await this.#ready(owner, mid, wsId); const s0 = await this.state(owner, mid, wsId); const p = s0.plans.find(x => x.id === planId); if (!p) throw e('plan_not_found', 'Plan not found.', 404); if (p.status !== 'approved') throw e('plan_not_approved', 'Edits need an approved plan.', 403);
    if (s0.batches.some(b => ['pending', 'uncertain'].includes(b.status))) throw e('batch_uncertain', 'An earlier edit batch has an unproven outcome. Reconcile it (verify or revert) before more edits.', 409);
    if (!Array.isArray(edits) || !edits.length || edits.length > 20) throw e('invalid_edits', '1–20 edits per call.'); const seen = new Set(); const plan = [];
    for (const ed of edits) { if (typeof ed?.path !== 'string' || typeof ed?.content !== 'string') throw e('invalid_edits', 'Each edit needs path and content.'); const nm = checkEntryName(ed.path, 240); if (!nm.ok) throw e('unsafe_path', `Unsafe path (${nm.reason}).`, 400); if (seen.has(nm.name)) throw e('invalid_edits', 'Duplicate path in batch.'); seen.add(nm.name); if (!inScope(p.scope, nm.name)) throw e('out_of_scope', `${nm.name} is outside the approved scope.`, 403); if (hasSecretContent(ed.content)) throw e('credential_like_content', 'Refusing to write credential-like content.', 422); if (Buffer.byteLength(ed.content) > 5 * 1024 * 1024) throw e('file_too_large', 'File too large.', 413); const data = Buffer.from(ed.content); let prev = null; try { prev = await this.engine.readFile(owner, mid, wsId, nm.name); } catch (x) { if (x.code !== 'file_not_found') throw x; } plan.push({ path: nm.name, data, prev, prevSha: prev ? sha(prev) : null, newSha: sha(data) }); }
    if (core) for (const x of plan) { const ex = core.expected.get(x.path); if (!ex || ex.newSha !== x.newSha) throw e('content_mismatch', `${x.path}: content differs from what was reviewed.`, 409); if ((ex.baseSha ?? null) !== x.prevSha) throw e('stale_base', `${x.path} changed since the preview; preview again.`, 409); }
    if (plan.every(x => x.prevSha === x.newSha)) { // retry of an already-applied batch: nothing to write, nothing re-recorded
      // Phase 4.2f: if STORED truth says a batch for this plan already applied exactly these contents (e.g. the first call's response was lost after the finalise commit), return it so the caller can finish
      // (markApplied) instead of leaving the run stranded. Only an `applied` record counts; pending/uncertain batches were refused above and are never inferred from file contents.
      const prior0 = s0.batches.find(b => b.planId === planId && b.status === 'applied' && plan.every(x => b.files?.some(f => f.path === x.path && f.newSha === x.newSha)));
      return prior0 ? { duplicate: true, noop: true, batchId: prior0.id, edits: s0.edits.filter(x => x.batchId === prior0.id) } : { duplicate: true, noop: true, batchId: null, edits: [] };
    }
    let src = core ? core.source.taskId : null; if (!core && sourceTaskId) { if (!this.tasks) throw e('task_resolution_unavailable', 'Task verification unavailable.', 501); const t = await this.tasks.resolve(owner, mid, String(sourceTaskId)); src = t.id; }
    const batchId = `batch-${sha(planId + plan.map(x => `${x.path}:${x.newSha}:${x.prevSha}`).join('|')).slice(0, 12)}`; const prior = s0.batches.find(b => b.id === batchId); if (prior?.status === 'applied') return { duplicate: true, batchId, edits: s0.edits.filter(x => x.batchId === batchId) };
    const jd = this.#journalDir(owner, mid, wsId); await mkdir(jd, { recursive: true, mode: 0o700 }); const jf = join(jd, `${batchId}.json`); const journal = { batchId, files: plan.map(x => ({ path: x.path, prevSha: x.prevSha, newSha: x.newSha, prev: x.prev ? x.prev.toString('base64') : null })) };
    await writeFile(jf + '.tmp', JSON.stringify(journal), { mode: 0o600 }); await rename(jf + '.tmp', jf);
    const rec = { id: batchId, planId, status: 'pending', startedAt: Date.now(), files: plan.map(x => ({ path: x.path, prevSha: x.prevSha, newSha: x.newSha })), by: userId(owner), sourceTaskId: src, sourceTaskVerified: !!core, ...(core ? { provenance: { kind: core.kind || PROVENANCE_KIND, ...core.source } } : {}) };
    await this.#mutate(owner, mid, wsId, s => { s.batches = s.batches.filter(b => b.id !== batchId); s.batches.push(rec); return s; }); // if this fails nothing was written
    const done = []; try {
      for (const x of plan) { const cur = await this.engine.readFile(owner, mid, wsId, x.path).then(b => sha(b), () => null); if (cur !== x.prevSha) throw e('concurrent_change', `${x.path} changed during the operation.`, 409); await this.engine.writeFile(owner, mid, wsId, x.path, x.data); done.push(x); if (this.hooks.afterWrite) await this.hooks.afterWrite(done.length); }
    } catch (err) {
      let rolled = true; for (const x of done.reverse()) { try { if (x.prev) await this.engine.writeFile(owner, mid, wsId, x.path, x.prev); else await this.engine.deleteFile(owner, mid, wsId, x.path); } catch { rolled = false; } }
      try { await this.#mutate(owner, mid, wsId, s => { const b = s.batches.find(y => y.id === batchId); b.status = rolled ? 'rolled_back' : 'uncertain'; b.error = String(err.code || err.message).slice(0, 100); return s; }); } catch { /* stays pending => treated as uncertain */ }
      throw Object.assign(e(rolled ? 'batch_failed_rolled_back' : 'batch_uncertain', rolled ? `Edit failed and was rolled back (${err.code || 'error'}). Nothing was changed.` : 'Edit failed and rollback was incomplete; reconcile before continuing.', err.status || 500), { cause: err });
    }
    const dg = await this.digest(owner, mid, wsId);
    try { if (this.hooks.beforeFinalize) await this.hooks.beforeFinalize(); const out = []; await this.#mutate(owner, mid, wsId, s => { const b = s.batches.find(y => y.id === batchId); b.status = 'applied'; b.finishedAt = Date.now(); const when = Date.now(); const recs = plan.map(x => ({ path: x.path, sha256: x.newSha, size: x.data.length, planId, batchId, actor: { kind: 'user', id: userId(owner) }, sourceTaskId: src, sourceTaskVerified: !!core, ...(core ? { provenance: { kind: core.kind || PROVENANCE_KIND, ...core.source, contentSha256: x.newSha } } : {}), at: when })); s.edits.push(...recs); s.edits = s.edits.slice(-500); out.length = 0; out.push(...recs); return s; }); return { batchId, edits: out, digest: dg }; }
    catch (err) { throw Object.assign(e('edit_outcome_uncertain', 'Files were written but the record could not be finalised. Reconcile (verify or revert) before more edits; do not retry blindly.', 500), { cause: err }); }
  }
  /** Preview CORE-generated contents extracted SERVER-SIDE from the stored task record. Requires an approved plan; nothing is written. */
  async previewCoreEdits(owner, mid, wsId, planId, taskId) {
    await this.#ready(owner, mid, wsId); const s0 = await this.state(owner, mid, wsId); const p = s0.plans.find(x => x.id === planId); if (!p) throw e('plan_not_found', 'Plan not found.', 404); if (p.status !== 'approved') throw e('plan_not_approved', 'Preview needs an approved plan.', 403);
    if (!this.tasks) throw e('task_resolution_unavailable', 'Task verification unavailable.', 501); const t = await this.tasks.resolve(owner, mid, String(taskId || ''));
    const x = extractCoreContent(t.task, { inScope: pth => inScope(p.scope, pth) });
    const items = []; for (const it of x.items) { let prev = null; try { prev = await this.engine.readFile(owner, mid, wsId, it.path); } catch (er) { if (er.code !== 'file_not_found') throw er; } const baseSha = prev ? sha(prev) : null; items.push({ path: it.path, bytes: it.bytes, summary: it.summary, newSha: it.newSha, baseSha, action: !prev ? 'create' : baseSha === it.newSha ? 'unchanged' : 'modify', preview: it.content.slice(0, 4000), truncated: it.content.length > 4000 }); }
    return { planId, source: x.source, items, rejected: x.rejected, provenance: { kind: PROVENANCE_KIND, proves: 'Bytes equal the server-held CORE task record.', doesNotProve: 'Correctness, safety, tests, or that any model other than the recorded routing produced it.' } };
  }
  /** Apply CORE-generated contents. The client supplies ONLY the task id and the {path,newSha,baseSha} it reviewed; content is re-extracted from the task record and must hash-match. */
  applyCoreEdits(owner, mid, wsId, planId, taskId, expected) {
    return serial(`${mid}:${wsId}`, async () => {
      await this.#ready(owner, mid, wsId); const s0 = await this.state(owner, mid, wsId); const p = s0.plans.find(x => x.id === planId); if (!p) throw e('plan_not_found', 'Plan not found.', 404); if (p.status !== 'approved') throw e('plan_not_approved', 'Edits need an approved plan.', 403);
      if (!Array.isArray(expected) || !expected.length || expected.length > 20) throw e('invalid_edits', 'List the 1–20 reviewed files ({path,newSha,baseSha}).');
      if (!this.tasks) throw e('task_resolution_unavailable', 'Task verification unavailable.', 501); const t = await this.tasks.resolve(owner, mid, String(taskId || ''));
      const x = extractCoreContent(t.task, { inScope: pth => inScope(p.scope, pth) }); const byPath = new Map(x.items.map(i => [i.path, i])); const exp = new Map(); const edits = [];
      for (const r of expected) { const nm = checkEntryName(String(r?.path || ''), 240); const it = nm.ok ? byPath.get(nm.name) : null; if (!it) throw e('not_in_task_output', `${String(r?.path || '').slice(0, 80)} is not valid content in that CORE task's output.`, 422); if (exp.has(it.path)) throw e('invalid_edits', 'Duplicate path.'); if (typeof r.newSha !== 'string' || r.newSha !== it.newSha) throw e('content_mismatch', `${it.path}: content differs from what was reviewed.`, 409); exp.set(it.path, { newSha: it.newSha, baseSha: typeof r.baseSha === 'string' ? r.baseSha : null }); edits.push({ path: it.path, content: it.content }); }
      return this.#apply(owner, mid, wsId, planId, edits, null, { source: x.source, expected: exp });
    });
  }
  /** Preview contents produced by an orchestration RUN (server-held record, mission-owned). `items` come from collectRunOutputs(run); nothing is written. */
  async previewRunEdits(owner, mid, wsId, planId, run, collect) {
    await this.#ready(owner, mid, wsId); const s0 = await this.state(owner, mid, wsId); const p = s0.plans.find(x => x.id === planId); if (!p) throw e('plan_not_found', 'Plan not found.', 404); if (p.status !== 'approved') throw e('plan_not_approved', 'Preview needs an approved plan.', 403);
    if (run.state !== 'awaiting_approval') throw e('run_not_ready', `Run is "${run.state}"; only a run awaiting your approval can be applied.`, 409);
    const x = collect(run, { inScope: pth => inScope(p.scope, pth) }); const items = [];
    for (const it of x.items) { let prev = null; try { prev = await this.engine.readFile(owner, mid, wsId, it.path); } catch (er) { if (er.code !== 'file_not_found') throw er; } const baseSha = prev ? sha(prev) : null; items.push({ path: it.path, bytes: it.bytes, summary: it.summary, newSha: it.newSha, baseSha, action: !prev ? 'create' : baseSha === it.newSha ? 'unchanged' : 'modify', preview: it.content.slice(0, 4000), truncated: it.content.length > 4000 }); }
    return { planId, source: x.source, items, rejected: x.rejected, provenance: { kind: 'orchestration_run', proves: 'Bytes equal the server-held run record.', doesNotProve: 'Correctness, safety, or that project tests pass (tests are BLOCKED). Review status is in source.verification.' } };
  }
  /** Apply run outputs. Level 3: the caller (server) has verified the user's explicit confirm. The client supplies only the reviewed {path,newSha,baseSha}; content is re-read from the run record and must hash-match. */
  applyRunEdits(owner, mid, wsId, planId, run, collect, expected) {
    return serial(`${mid}:${wsId}`, async () => {
      await this.#ready(owner, mid, wsId); const s0 = await this.state(owner, mid, wsId); const p = s0.plans.find(x => x.id === planId); if (!p) throw e('plan_not_found', 'Plan not found.', 404); if (p.status !== 'approved') throw e('plan_not_approved', 'Edits need an approved plan.', 403);
      if (run.state !== 'awaiting_approval') throw e('run_not_ready', `Run is "${run.state}"; only a run awaiting your approval can be applied.`, 409);
      if (!Array.isArray(expected) || !expected.length || expected.length > 20) throw e('invalid_edits', 'List the 1–20 reviewed files ({path,newSha,baseSha}).');
      const x = collect(run, { inScope: pth => inScope(p.scope, pth) }); const byPath = new Map(x.items.map(i => [i.path, i])); const exp = new Map(); const edits = [];
      for (const r of expected) { const nm = checkEntryName(String(r?.path || ''), 240); const it = nm.ok ? byPath.get(nm.name) : null; if (!it) throw e('not_in_run_output', `${String(r?.path || '').slice(0, 80)} is not in this run's output.`, 422); if (exp.has(it.path)) throw e('invalid_edits', 'Duplicate path.'); if (typeof r.newSha !== 'string' || r.newSha !== it.newSha) throw e('content_mismatch', `${it.path}: content differs from what was reviewed.`, 409); exp.set(it.path, { newSha: it.newSha, baseSha: typeof r.baseSha === 'string' ? r.baseSha : null }); edits.push({ path: it.path, content: it.content }); }
      const out = await this.#apply(owner, mid, wsId, planId, edits, null, { source: { ...x.source, runId: run.id }, expected: exp, kind: 'orchestration_run' });
      if (out.batchId && x.source.verification === 'independent_review_passed') { const dg = await this.digest(owner, mid, wsId); const rv = run.reviews.at(-1); await this.#mutate(owner, mid, wsId, s => { s.reviews.push({ id: `rev-${s.reviews.length + 1}`, planId, digest: dg, at: Date.now(), stale: false, notes: 'Independent model review recorded by the orchestration run before application; verdict derived from the run record.', reviewerType: 'orchestration_run', reviewer: `run:${run.id}`, provider: rv?.reviewer?.provider || null, model: rv?.reviewer?.model || null, modelRecorded: !!rv?.reviewer?.model, independent: true, verdict: 'PASS', verdictSource: 'orchestration_run_record' }); return s; }); }
      return out;
    });
  }
  /** Resolve a pending/uncertain batch by checking real file state: verify (all new content present) or revert (restore journaled prior content). */
  async reconcile(owner, mid, wsId, batchId, action) {
    return serial(`${mid}:${wsId}`, async () => { const s = await this.state(owner, mid, wsId); const b = s.batches.find(x => x.id === batchId); if (!b) throw e('batch_not_found', 'Batch not found.', 404); if (!['pending', 'uncertain'].includes(b.status)) throw e('batch_settled', `Batch is already ${b.status}.`, 409);
      const cur = async p => this.engine.readFile(owner, mid, wsId, p).then(d => sha(d), () => null);
      if (action === 'verify') { for (const f of b.files) if ((await cur(f.path)) !== f.newSha) throw e('not_all_applied', 'Not every file has the batch\'s content; revert instead.', 409); await this.#mutate(owner, mid, wsId, st => { const x = st.batches.find(y => y.id === batchId); x.status = 'applied'; x.reconciled = 'verified'; st.edits.push(...b.files.map(f => ({ path: f.path, sha256: f.newSha, planId: b.planId, batchId, actor: { kind: 'user', id: userId(owner) }, sourceTaskId: b.sourceTaskId, sourceTaskVerified: false, at: Date.now(), reconciled: true }))); return st; }); return { status: 'applied' }; }
      if (action === 'revert') { const j = JSON.parse(await readFile(join(this.#journalDir(owner, mid, wsId), `${batchId}.json`), 'utf8')); for (const f of j.files) { if (f.prev !== null) await this.engine.writeFile(owner, mid, wsId, f.path, Buffer.from(f.prev, 'base64')); else await this.engine.deleteFile(owner, mid, wsId, f.path).catch(() => {}); } for (const f of j.files) if ((await cur(f.path)) !== f.prevSha) throw e('revert_incomplete', 'Revert could not be proven.', 500); await this.#mutate(owner, mid, wsId, st => { const x = st.batches.find(y => y.id === batchId); x.status = 'rolled_back'; x.reconciled = 'reverted'; return st; }); return { status: 'rolled_back' }; }
      throw e('invalid_action', 'action must be verify or revert.'); });
  }
  /** Review record. Model reviews are bound to a real CORE reviewer task (owned, mission-linked, completed); the verdict is DERIVED from that task's evidence, never taken from the client. Human reviews are kept but labelled. */
  async review(owner, mid, wsId, planId, { reviewerTaskId = null, verdict = null, name = '', notes = '' }) {
    const s0 = await this.state(owner, mid, wsId); const p = s0.plans.find(x => x.id === planId); if (!p) throw e('plan_not_found', 'Plan not found.', 404); if (p.status !== 'approved') throw e('plan_not_approved', 'Only an approved plan can be reviewed.', 409);
    const dg = await this.digest(owner, mid, wsId); const entry = { id: `rev-${s0.reviews.length + 1}`, planId, digest: dg, at: Date.now(), notes: String(redactDeep(notes)).slice(0, 1000), stale: false };
    const authorTasks = new Set([p.proposer?.taskId, ...s0.edits.filter(x => x.planId === planId).map(x => x.sourceTaskId)].filter(Boolean));
    if (reviewerTaskId) {
      if (!this.tasks) throw e('task_resolution_unavailable', 'Task verification unavailable.', 501); const t = await this.tasks.resolve(owner, mid, String(reviewerTaskId)); if (t.state !== 'completed') throw e('reviewer_task_incomplete', `Reviewer task is "${t.state}", not completed.`, 409);
      if (authorTasks.has(t.id)) throw e('not_independent', 'That CORE task proposed or sourced this change; it cannot review it.', 409); if (!String(t.request || '').includes(dg.slice(0, 16))) throw e('review_not_bound_to_version', 'The reviewer task does not reference the current workspace version (digest). Re-run the review for the current files.', 409);
      const authorModels = new Set([p.proposer?.routing?.model, ...[...authorTasks].map(() => null)].filter(Boolean)); const m = t.routing?.model || null; const sameModel = !!(m && authorModels.has(m));
      Object.assign(entry, { reviewerType: 'core_task', reviewer: `core:${t.id}`, reviewerTaskId: t.id, provider: t.routing?.providerId || null, model: m, modelRecorded: !!m, independent: !sameModel, sameModelAsAuthor: sameModel, verdict: t.evidenceKind === 'core_verified' ? 'PASS' : t.evidenceKind === 'blocked' ? 'FAIL' : 'NOT TESTED', verdictSource: 'derived_from_task_evidence' });
    } else {
      if (!VERDICTS.has(verdict)) throw e('invalid_verdict', 'Verdict must be PASS, FAIL, CONFLICT or NOT TESTED.');
      Object.assign(entry, { reviewerType: 'human', reviewer: userId(owner), displayName: String(name || '').trim().slice(0, 60) || null, independent: false, verdict, verdictSource: 'user_statement', identityNote: 'Signed-in account; name is a label only. Not an independent verification.' });
    }
    await this.#mutate(owner, mid, wsId, s => { s.reviews.push(entry); return s; }); return entry;
  }
  /** Evidence. Reviews whose digest differs from the current workspace are stale. A review PASS is never test evidence; missing checks stay NOT TESTED/BLOCKED. */
  async evidence(owner, mid, wsId) {
    const s = await this.state(owner, mid, wsId); const plan = [...s.plans].reverse().find(p => p.status === 'approved'); const dg = (await this.engine.state(owner, mid, wsId))?.status === 'ready' ? await this.digest(owner, mid, wsId) : null;
    if (!plan) return { kind: 'no_approved_plan', blocksRelease: false, deterministicChecks: SANDBOX_STATUS, plan: null, edits: [], reviews: [], batches: [], digest: dg };
    const edits = s.edits.filter(x => x.planId === plan.id), batches = s.batches.filter(b => b.planId === plan.id), reviews = s.reviews.filter(r => r.planId === plan.id).map(r => ({ ...r, stale: r.stale || r.digest !== dg })), live = reviews.filter(r => !r.stale); let kind;
    if (batches.some(b => ['pending', 'uncertain'].includes(b.status))) kind = 'blocked_uncertain_edit'; else if (live.some(r => ['FAIL', 'CONFLICT'].includes(r.verdict))) kind = 'blocked'; else if (!edits.length) kind = 'no_edits';
    else if (live.some(r => r.verdict === 'PASS' && r.independent)) kind = 'review_passed_tests_blocked'; else if (live.some(r => r.verdict === 'PASS' && r.reviewerType === 'human')) kind = 'human_review_passed_tests_blocked'; else kind = 'unreviewed';
    const provenanceSummary = { server_task_record: edits.filter(x => x.provenance?.kind === PROVENANCE_KIND).length, ...(edits.some(x => x.provenance?.kind === 'orchestration_run') ? { orchestration_run: edits.filter(x => x.provenance?.kind === 'orchestration_run').length } : {}), user_entered_or_unverified: edits.filter(x => !['orchestration_run', PROVENANCE_KIND].includes(x.provenance?.kind)).length };
    return { kind, blocksRelease: ['blocked', 'blocked_uncertain_edit'].includes(kind), provenanceSummary, deterministicChecks: SANDBOX_STATUS, plan: { id: plan.id, summary: plan.summary, scope: plan.scope, planHash: plan.planHash, proposer: plan.proposer, decidedBy: plan.decidedBy, decidedAt: plan.decidedAt }, edits, reviews, batches, digest: dg };
  }
}
