// /api/missions — durable missions linked to CORE tasks. Session-scoped (ownership enforced). Never executes tools: execution stays in /api/core-task and /api/core-action.
import { validateRequest } from './_lib/request.js';
import { requireOwnerSession, deriveOwnerId } from './_lib/auth.js';
import { DeviceBridgeStore, verifyBridgeToken } from './_lib/termux-bridge.js';
import { LeadPipelineStore } from './_lib/lead-pipeline.js';
import { getTaskStore } from './_lib/task-store.js';
import { MissionStore } from './_lib/mission-store.js';
import { inspectZip, scanArchive } from './_lib/zip-inspector.js';
import { getArtifactStore } from './_lib/artifact-runtime.js';
import { WorkspaceEngine } from './_lib/workspace-engine.js';
import { LIMITS } from './_lib/core-runner.js';
import { ChangeControl } from './_lib/change-control.js';
import { buildPlanFromTask } from './_lib/plan-bridge.js';
import { evaluateEvidence } from '../src/lib/agents/mission-machine.js';
import { readDocumentAsync, supportMatrix } from './_lib/document-handlers.js';
import { artifactRole } from '../src/lib/mission-client.js';
import { analyzeProject } from './_lib/project-analyzer.js';
import { computePipeline } from './_lib/project-pipeline.js';
import { BrowserJobStore } from './_lib/browser-jobs.js';
import { ReleasePackager } from './_lib/release-packager.js';
import { runtimeAction, RUN_ACTIONS, SYSTEM_ACTIONS } from './_lib/run-runtime.js';
import { discoverProviderStatus } from './_lib/gateway.js';
import { storageGet, storagePost, STORAGE_ACTIONS } from './_lib/storage-actions.js';
import { isQuotaFailure, resumeFromQuota } from './_lib/quota-pause.js';
import { handleEngineStorageFailure, quotaCauseOf, EDIT_UNCERTAIN_CODES, EDIT_UNCERTAIN_NOTE } from './_lib/engine-guard.js';
const ACTIONS = new Set(['create', 'transition', 'resume_external', 'link_task', 'checkpoint', 'heartbeat', 'bind_step', 'inspect_zip', 'import_local', 'recover', 'store_input', 'create_workspace', 'workspace_status', 'workspace_write', 'package_release', 'download_artifact', 'list_artifacts', 'cleanup_mission', 'workspace_read', 'propose_plan', 'approve_plan', 'apply_edits', 'record_review', 'change_status', 'core_context', 'reconcile_batch', 'plan_from_task', 'preview_core_edits', 'apply_core_edits', 'read_document', 'browser_job_create', 'browser_job_list', 'browser_job_report', 'browser_job_cancel', 'browser_job_audit', 'analyze_project', 'pipeline_status', ...RUN_ACTIONS, ...SYSTEM_ACTIONS]);
const pub = m => { const { _version, ...rest } = m; return rest; };
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'POST'].includes(req.method)) return res.status(405).json({ error: 'Method not allowed.' });
  if (!validateRequest(req, res, 4_000_000)) return;
  if (req.method === 'POST' && req.headers?.['x-bridge-token'] !== undefined) {
    const check = verifyBridgeToken(req.headers['x-bridge-token']);
    if (!check.ok) return res.status(check.code === 'bridge_not_configured' ? 503 : 401).json({ error: check.code === 'bridge_not_configured' ? 'Termux bridge is not configured on this server.' : 'Invalid bridge token.', code: check.code });
    const owner = process.env.ENABLE_STABLE_OWNER_ID === 'true' ? deriveOwnerId() : String(req.body?.owner || deriveOwnerId() || '');
    if (!owner) return res.status(503).json({ error: 'Owner identity unavailable.' });
    const br = new DeviceBridgeStore(getTaskStore().a); const rb = req.body || {};
    try {
      if (rb.op === 'claim') return res.status(200).json({ claimed: await br.claimNext(owner, rb.deviceId, rb.actions) });
      if (rb.op === 'complete') return res.status(200).json({ job: await br.complete(owner, rb.jobId, rb) });
      if (rb.op === 'ingest_leads') {
        const lp = new LeadPipelineStore(getTaskStore().a);
        return res.status(201).json(await lp.ingest(owner, rb.leads, { source: rb.source || 'termux_hourly' }));
      }
      return res.status(400).json({ error: 'Unsupported runner op (use claim, complete, or ingest_leads).' });
    } catch (e) { return res.status(e.status || 400).json({ error: e.message, code: e.code || 'bridge_error' }); }
  }
  const sess = await requireOwnerSession(req, res); if (!sess) return;
  const sid = sess.ownerId;
  const ms = new MissionStore(getTaskStore());
  try {
    if (req.method === 'GET') {
      const q = req.query || {};
      { const sg = await storageGet(sid, getTaskStore(), q); if (sg) return res.status(sg.status).json(sg.body); }
      if (q.export === '1') return res.status(200).json(await ms.exportAll(sid));
      if (q.id) { const m = await ms.get(sid, String(q.id)); return m ? res.status(200).json({ mission: pub(m), storage: ms.storageReport() }) : res.status(404).json({ error: 'Mission not found.', code: 'not_found' }); }
      return res.status(200).json({ missions: (await ms.list(sid)).map(pub), storage: ms.storageReport() });
    }
    const b = req.body || {}; if (STORAGE_ACTIONS.includes(b.action)) { const o = await storagePost(sid, getTaskStore(), b); return res.status(o.status).json(o.body); }
    if (!ACTIONS.has(b.action)) return res.status(400).json({ error: 'Unknown action.', code: 'unknown_action' });
    if (b.action === 'create') return res.status(201).json({ mission: pub(await ms.create(sid, b.mission || {})) });
    if (b.action === 'import_local') {
      const out = []; for (const lm of (Array.isArray(b.missions) ? b.missions : []).slice(0, 50)) {
        try { out.push({ localId: lm.id, mission: pub(await ms.create(sid, { title: lm.title, objective: lm.outcome || lm.objective, steps: (lm.steps || []).map(s => ({ text: s.text })), migratedFrom: `local:${lm.id}` })) }); }
        catch (e) { out.push({ localId: lm?.id, error: e.code || 'error' }); } } // local data is never modified or deleted by this call
      return res.status(200).json({ results: out });
    }
    if (b.action === 'recover') return res.status(200).json({ report: await ms.recover(sid), note: 'Recovery reconciles state only; it never re-executes tools.' });
    if (RUN_ACTIONS.includes(b.action) || SYSTEM_ACTIONS.includes(b.action)) { const out = await runtimeAction({ sid, ms, adapter: getTaskStore().a, env: process.env, discover: discoverProviderStatus }, b); return res.status(out.status).json(out.body); }
    const id = String(b.id || ''); if (!id) return res.status(400).json({ error: 'id required.', code: 'invalid_request' });
    if (b.action === 'resume_external') { const r = await resumeFromQuota({ ms, adapter: getTaskStore().a, owner: sid, missionId: id }); return res.status(200).json({ resumed: r.resumed, alreadyResumed: r.alreadyResumed === true, mission: pub(r.mission), note: r.note }); }
    if (b.action === 'transition') return res.status(200).json({ mission: pub(await ms.transition(sid, id, String(b.to), { actor: 'user', reason: String(b.reason || '').slice(0, 200), attestation: b.attestation === true, acknowledgeUnverified: b.acknowledgeUnverified === true })) });
    if (b.action === 'link_task') return res.status(200).json({ mission: pub(await ms.linkTask(sid, id, b.taskId)) });
    if (b.action === 'inspect_zip') {
      if (typeof b.contentBase64 !== 'string' || b.contentBase64.length > 4_000_000) return res.status(413).json({ error: 'Archive too large for this route (max ≈3 MB). Larger files need the not-yet-built direct-upload path.', code: 'archive_too_large' });
      if (!(await ms.get(sid, id))) return res.status(404).json({ error: 'Mission not found.', code: 'not_found' });
      const buf = Buffer.from(b.contentBase64, 'base64'); const r = inspectZip(buf, { maxArchiveBytes: 3 * 1024 * 1024 });
      if (!r.ok) return res.status(422).json({ error: r.errors[0].message, code: r.errors[0].code, executed: false });
      const sc = scanArchive(buf, r.manifest); const mf = r.manifest;
      const summary = { entryCount: mf.entryCount, rejected: mf.rejected.length, nested: mf.nested.length, sensitiveFiles: mf.sensitive.length, credentialLikeContent: sc.flagged.length, declaredExpandedBytes: mf.totals.declaredExpanded };
      const m = await ms.addArtifact(sid, id, 'input', { name: b.name, sha256: mf.sha256, size: mf.size, status: 'inspected', summary, overview: sc.overview });
      return res.status(200).json({ mission: pub(m), inspection: { sha256: mf.sha256, summary, rejected: mf.rejected.slice(0, 50), nested: mf.nested, sensitive: mf.sensitive, flagged: sc.flagged, readErrors: sc.readErrors, overview: sc.overview }, executed: false, note: 'Static inspection only. The archive bytes are not retained; only this reference is stored.' });
    }
    if (['browser_job_create', 'browser_job_list', 'browser_job_report', 'browser_job_cancel', 'browser_job_audit'].includes(b.action)) {
      if (!(await ms.get(sid, id))) return res.status(404).json({ error: 'Mission not found.', code: 'not_found' }); const bj = new BrowserJobStore(getTaskStore().a);
      if (b.action === 'browser_job_audit') return res.status(200).json({ audit: await bj.audit(sid, id) });
      if (b.action === 'browser_job_list') return res.status(200).json({ jobs: await bj.list(sid, id) });
      if (b.action === 'browser_job_create') { const j = await bj.create(sid, id, { provider: b.provider, prompt: b.prompt, files: b.files, confirm: b.confirm === true, purpose: b.purpose, mode: b.mode, termsAcknowledged: b.termsAcknowledged === true }); await ms.addCheckpoint(sid, id, `Browser task ${j.id} approved for ${j.provider}`); return res.status(201).json({ job: j }); }
      if (b.action === 'browser_job_cancel') return res.status(200).json({ job: await bj.cancel(sid, id, String(b.jobId || '')) });
      const j = await bj.report(sid, id, String(b.jobId || ''), { state: String(b.state || ''), note: b.note, promptSha256: b.promptSha256, resultText: b.resultText, pageOrigin: b.pageOrigin }); if (j.state === 'waiting_for_external_service') await ms.addCheckpoint(sid, id, `Browser task ${j.id}: service limit reported; saved, waiting for legitimate access`); if (j.state === 'collected') await ms.addCheckpoint(sid, id, `Browser task ${j.id}: result collected (unverified)`); return res.status(200).json({ job: j });
    }
    if (['store_input', 'create_workspace', 'workspace_status', 'workspace_write', 'package_release', 'download_artifact', 'list_artifacts', 'cleanup_mission', 'workspace_read', 'propose_plan', 'approve_plan', 'apply_edits', 'record_review', 'change_status', 'core_context', 'reconcile_batch', 'plan_from_task', 'preview_core_edits', 'apply_core_edits', 'read_document', 'analyze_project', 'pipeline_status'].includes(b.action)) return await fileAction(sid, ms, id, b, res);
    if (b.action === 'bind_step') return res.status(200).json({ mission: pub(await ms.bindStepTask(sid, id, String(b.stepId || ''), b.taskId)) });
    if (b.action === 'checkpoint') return res.status(200).json({ mission: pub(await ms.addCheckpoint(sid, id, b.note)) });
    if (b.action === 'heartbeat') return res.status(200).json({ mission: pub(await ms.heartbeat(sid, id)) });
  } catch (e) {
    const qe = isQuotaFailure(e) ? e : quotaCauseOf(e); // Phase 4.2f: also a quota failure wrapped as the `cause` of a domain error (e.g. edit_outcome_uncertain)
    if (qe) { // confirmed quota exhaustion (real or locally halted): stop, one bounded pause attempt, never retry, truthful persistence report
      const uncertain = qe !== e && EDIT_UNCERTAIN_CODES.has(e.code); const sg = await handleEngineStorageFailure({ store: getTaskStore(), owner: sid, e: qe, missionId: String(req.body?.id || req.query?.id || '') || null, ...(uncertain ? { toolMayHaveRun: true, uncertainNote: EDIT_UNCERTAIN_NOTE, underlyingCode: e.code } : {}) }); return res.status(sg.status).json(sg.body);
    }
    return res.status(e.status || 500).json({ error: e.code ? e.message : 'Mission operation failed.', code: e.code || 'mission_error' });
  }
}

// Phase D.1-D.3 actions. Execution of uploaded code never happens here: store, extract (approved regular files only), edit, package, export.
async function fileAction(sid, ms, id, b, res) {
  const store = getArtifactStore(); const engine = new WorkspaceEngine(store); const tasks = { async resolve(owner, mid, taskId) { const m = await ms.get(owner, mid); if (!m?.linkedTasks.some(l => l.taskId === taskId)) throw Object.assign(new Error('That CORE task is not linked to this mission.'), { code: 'task_not_linked', status: 403 }); const t = await ms.ts.getTask(owner, taskId); if (!t) throw Object.assign(new Error('CORE task not found for this session.'), { code: 'task_not_found', status: 404 }); let kind = null; if (t.state === 'completed') kind = evaluateEvidence([t]).kind; return { id: t.id, state: t.state, agents: t.agents, routing: t.routing || null, request: t.request, evidenceKind: kind, task: t }; } }; const mission = await ms.get(sid, id); if (!mission) return res.status(404).json({ error: 'Mission not found.', code: 'not_found' });
  const cc = new ChangeControl(store, engine, { tasks }); const ctx = { owner: sid, ...mission }; const wsId = String(b.workspaceId || '');
  if (b.action === 'store_input') {
    if (typeof b.contentBase64 !== 'string' || b.contentBase64.length > 4_000_000) return res.status(413).json({ error: 'Archive too large for this route (max ≈3 MB).', code: 'archive_too_large' });
    const buf = Buffer.from(b.contentBase64, 'base64'); const r = inspectZip(buf, { maxArchiveBytes: 3 * 1024 * 1024 }); if (!r.ok) return res.status(422).json({ error: r.errors[0].message, code: r.errors[0].code, executed: false });
    const sc = scanArchive(buf, r.manifest); const meta = await store.put(sid, ctx, { kind: 'input', name: b.name, buf, expectedSha256: typeof b.sha256 === 'string' ? b.sha256 : null });
    if (meta.status !== 'stored') return res.status(409).json({ error: 'An identical upload is still being confirmed by storage. It was NOT recorded as stored. Try again shortly.', code: 'upload_in_progress', retry: true });
    const mf = r.manifest; const summary = { entryCount: mf.entryCount, rejected: mf.rejected.length, nested: mf.nested.length, sensitiveFiles: mf.sensitive.length, credentialLikeContent: sc.flagged.length };
    const m = await ms.addArtifact(sid, id, 'input', { name: meta.name, sha256: meta.sha256, size: meta.size, status: 'stored', summary, overview: sc.overview, blobId: meta.blobId });
    return res.status(200).json({ mission: pub(m), artifact: meta, executed: false, storage: store.storageReport() });
  }
  if (b.action === 'list_artifacts') return res.status(200).json({ artifacts: await store.list(sid, id), usage: await store.usage(sid, id), storage: store.storageReport() });
  if (b.action === 'create_workspace') { const st = await engine.create(sid, ctx, String(b.blobId || '')); return res.status(st.duplicate ? 200 : 201).json({ workspace: { id: st.id, status: st.status, fileCount: st.files.length, excluded: st.excluded, inventory: st.inventory, duplicate: !!st.duplicate }, executed: false }); }
  if (b.action === 'workspace_status') { const st = await engine.state(sid, id, wsId); if (!st) return res.status(404).json({ error: 'Working copy not found.', code: 'not_found' }); const c = st.status === 'ready' ? await engine.changes(sid, id, wsId) : null; return res.status(200).json({ workspace: { id: st.id, status: st.status, inventory: st.inventory, excluded: st.excluded, changes: c?.changes || null, files: c ? c.files.slice(0, 500) : [] } }); }
  if (b.action === 'workspace_write') { const ev0 = await cc.state(sid, id, wsId); const plan = [...ev0.plans].reverse().find(p => p.status === 'approved'); if (!plan) return res.status(403).json({ error: 'Editing needs an approved plan.', code: 'plan_not_approved' }); const r = await cc.applyEdits(sid, id, wsId, plan.id, [{ path: String(b.path || ''), content: String(b.content ?? '') }]); return res.status(200).json({ written: r.edits?.[0] || null, batchId: r.batchId }); }
  if (b.action === 'package_release') {
    const pk = new ReleasePackager(store, engine); const r = await pk.package(sid, ctx, wsId, { rootName: b.rootName, evidence: await cc.evidence(sid, id, wsId) });
    await ms.addArtifact(sid, id, 'output', { name: r.archive.name, sha256: r.archive.sha256, size: r.archive.size, status: 'verified', blobId: r.archive.blobId, role: 'release_archive', verification: { status: 'verified', at: Date.now(), checks: ['central_directory', 'entry_crc_size', 'per_file_sha256'] }, summary: r.summary });
    const m = await ms.addArtifact(sid, id, 'output', { name: r.manifest.name, sha256: r.manifest.sha256, size: r.manifest.size, status: 'verified', blobId: r.manifest.blobId, role: 'release_manifest' });
    try { const { NotificationStore } = await import('./_lib/notifications.js'); await new NotificationStore(getTaskStore().a).emit(sid, { event: 'release_ready', missionId: id, ref: r.archive.sha256.slice(0, 16), title: m.title, detail: `${r.archive.name} (SHA-256 ${r.archive.sha256.slice(0, 12)}…) was packaged and integrity-verified; it is not deployed.` }); } catch { /* notification failure never affects the release */ }
    return res.status(200).json({ mission: pub(m), release: r.summary, note: 'Packaged and integrity-verified. Not deployed. Bytes are stored per the storage report, not in mission JSON.', storage: store.storageReport() });
  }
  if (b.action === 'workspace_read') { const st = await engine.state(sid, id, wsId); if (st?.status !== 'ready') return res.status(404).json({ error: 'Working copy not found.', code: 'not_found' }); const d = await engine.readFile(sid, id, wsId, String(b.path || '')); if (d.subarray(0, 2048).includes(0)) return res.status(415).json({ error: 'Binary file; not shown.', code: 'binary_file' }); if (d.length > 200_000) return res.status(413).json({ error: 'File too large to edit here (200 KB).', code: 'file_too_large' }); return res.status(200).json({ path: String(b.path), size: d.length, content: d.toString('utf8') }); }
  if (b.action === 'propose_plan') return res.status(201).json({ plan: await cc.propose(sid, id, wsId, { summary: b.summary, scope: b.scope, steps: b.steps, taskId: b.taskId }) });
  if (b.action === 'approve_plan') return res.status(200).json({ plan: await cc.approve(sid, id, wsId, String(b.planId || ''), { confirm: b.confirm === true, reject: b.reject === true }) });
  if (b.action === 'apply_edits') return res.status(200).json({ applied: await cc.applyEdits(sid, id, wsId, String(b.planId || ''), b.edits, { sourceTaskId: b.sourceTaskId }), executed: false });
  if (b.action === 'analyze_project') { const st = await engine.state(sid, id, wsId); if (st?.status !== 'ready') return res.status(404).json({ error: 'Working copy not found.', code: 'not_found' }); return res.status(200).json({ analysis: await analyzeProject({ files: st.files, excluded: st.excluded || [], read: p => engine.readFile(sid, id, wsId, p) }), executed: false }); }
  if (b.action === 'pipeline_status') { const arts = await store.list(sid, id); const st = wsId ? await engine.state(sid, id, wsId) : null; const ready = st?.status === 'ready'; const cst = ready ? await cc.state(sid, id, wsId) : null; const ev = ready ? await cc.evidence(sid, id, wsId) : null;
    return res.status(200).json({ pipeline: computePipeline({ inputs: arts.filter(a => artifactRole(a) === 'input_archive'), workspace: st ? { status: st.status, fileCount: st.files?.length } : null, plans: cst?.plans || [], edits: cst?.edits || [], batches: cst?.batches || [], reviews: ev?.reviews || [], evidence: ev, artifacts: arts.map(a => ({ ...a, role: artifactRole(a) })) }), executed: false }); }
  if (b.action === 'read_document') { const st = await engine.state(sid, id, wsId); if (st?.status !== 'ready') return res.status(404).json({ error: 'Working copy not found.', code: 'not_found' }); const d = await engine.readFile(sid, id, wsId, String(b.path || '')); const r = await readDocumentAsync(String(b.path), d); return res.status(r.ok ? 200 : 422).json({ document: r, supported: supportMatrix(), executed: false }); }
  if (b.action === 'preview_core_edits') return res.status(200).json({ preview: await cc.previewCoreEdits(sid, id, wsId, String(b.planId || ''), String(b.taskId || '')), executed: false });
  if (b.action === 'apply_core_edits') return res.status(200).json({ applied: await cc.applyCoreEdits(sid, id, wsId, String(b.planId || ''), String(b.taskId || ''), b.expected), executed: false });
  if (b.action === 'reconcile_batch') return res.status(200).json({ result: await cc.reconcile(sid, id, wsId, String(b.batchId || ''), String(b.mode || '')) });
  if (b.action === 'plan_from_task') { const t = await tasks.resolve(sid, id, String(b.taskId || '')); const cur = await engine.changes(sid, id, wsId); const pl = buildPlanFromTask(t.task, cur.files.map(f => f.path)); return res.status(201).json({ plan: await cc.propose(sid, id, wsId, { summary: pl.summary, scope: pl.scope, steps: pl.steps, taskId: t.id, extra: pl.extra }) }); }
  if (b.action === 'record_review') return res.status(200).json({ review: await cc.review(sid, id, wsId, String(b.planId || ''), { reviewerTaskId: b.reviewerTaskId, verdict: b.verdict, name: b.name, notes: b.notes }) });
  if (b.action === 'change_status') return res.status(200).json({ evidence: await cc.evidence(sid, id, wsId), state: (({ plans, batches }) => ({ plans, batches }))(await cc.state(sid, id, wsId)) });
  if (b.action === 'core_context') { const st = await engine.state(sid, id, wsId); if (st?.status !== 'ready') return res.status(404).json({ error: 'Working copy not found.', code: 'not_found' }); const inv = st.inventory; const items = [{ label: 'Project inventory', text: JSON.stringify({ languages: inv.languages, framework: inv.framework, packageManager: inv.packageManager, entryPoints: inv.entryPoints, scripts: inv.scripts, tests: inv.tests, buildConfig: inv.buildConfig, structure: inv.structure, securityConcerns: inv.securityConcerns }).slice(0, 3500) }, ...inv.modelContextSnippets.slice(0, 2).map(x => ({ label: x.path.slice(0, 60), text: x.text.slice(0, 1500) }))].slice(0, LIMITS.contextItems); return res.status(200).json({ context: items, note: 'Bounded, secret-filtered context for /api/core-task. Not the whole project.' }); }
  if (b.action === 'download_artifact') { const { meta, buf } = await store.read(sid, id, String(b.blobId || '')); return res.status(200).json({ artifact: meta, contentBase64: buf.toString('base64') }); }
  if (b.action === 'cleanup_mission') { if (b.confirm !== true) return res.status(400).json({ error: 'Cleanup deletes stored bytes; send confirm:true.', code: 'confirmation_required' }); return res.status(200).json(await store.cleanupMission(sid, id)); }
}
