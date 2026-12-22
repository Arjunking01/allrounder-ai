// POST /api/core-task — the ONLY entry that starts a CORE task. GET /api/core-task[?id=] — list / fetch the caller's own tasks.
// Contract: docs/CORE-API.md. Persistence + idempotency: api/_lib/task-store.js (see docs/PHASE-3.2-STORAGE.md for what is and is not global).
import { randomUUID } from 'node:crypto';
import { validateRequest } from './_lib/request.js';
import { requireSession } from './_lib/auth.js';
import { Core } from '../src/lib/agents/core.js';
import { redactSecrets } from '../src/lib/agents/guardian.js';
import { createDefaultToolRegistry } from '../src/lib/agents/default-tools.js';
import { getTaskStore } from './_lib/task-store.js';
import { configuredWorkspaces } from './_lib/workspace-inspector.js';
import { LIMITS, makeInvoke, publicTask, validateTaskResponse, commitTask, makeShouldStop, makeApprovalIssuer, reissueApprovalToken, runTool, registerRunning, unregisterRunning, expirePendingApprovals } from './_lib/core-runner.js';
import { runInference, checkManualSelection } from './_lib/inference.js';
import { memoryFor } from './_lib/tool-exec.js';
import { buildSnapshot } from './_lib/health-snapshot.js';
import { handleEngineStorageFailure } from './_lib/engine-guard.js';
export { publicTask, validateTaskResponse };

const KEY_RX = /^[A-Za-z0-9_-]{8,64}$/;
export function validateTaskRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Invalid request body.' };
  const { request, mode = 'auto', providerId, model, idempotencyKey, context = [], workspace, project, sheet, memory: mem } = body;
  if (typeof request !== 'string' || request.trim().length < 3 || request.length > LIMITS.request) return { error: `Describe the task in 3–${LIMITS.request} characters.` };
  if (!['auto', 'manual'].includes(mode)) return { error: 'Invalid routing mode.' };
  if (mode === 'manual' && (typeof providerId !== 'string' || providerId.length > 40 || typeof model !== 'string' || !model.trim() || model.length > 200)) return { error: 'Choose a configured provider and model.' };
  if (typeof idempotencyKey !== 'string' || !KEY_RX.test(idempotencyKey)) return { error: 'idempotencyKey must be 8–64 URL-safe characters.' };
  if (!Array.isArray(context) || context.length > LIMITS.contextItems) return { error: `At most ${LIMITS.contextItems} context items.` };
  let total = 0;
  for (const c of context) {
    if (!c || typeof c.label !== 'string' || typeof c.text !== 'string' || c.label.length > 60 || c.text.length > LIMITS.contextText) return { error: 'Invalid context item.' };
    total += c.text.length;
  }
  if (total > LIMITS.contextTotal) return { error: 'Context is too large.' };
  let ws = null;
  if (workspace !== undefined && workspace !== null) {
    if (typeof workspace !== 'object' || Array.isArray(workspace) || typeof workspace.id !== 'string' || !/^[a-z0-9_-]{1,32}$/i.test(workspace.id)) return { error: 'Invalid workspace.' };
    const files = workspace.files ?? [];
    if (!Array.isArray(files) || files.length > LIMITS.workspaceFiles || files.some(f => typeof f !== 'string' || f.length > 300)) return { error: `At most ${LIMITS.workspaceFiles} workspace files.` };
    if (workspace.search !== undefined && (typeof workspace.search !== 'string' || workspace.search.length > 100)) return { error: 'Invalid workspace search.' };
    ws = { id: workspace.id.toLowerCase(), files, ...(workspace.search ? { search: workspace.search } : {}) };
  }
  let pj = null; if (project !== undefined && project !== null) { if (typeof project !== 'string' || !/^[a-z0-9_-]{1,32}$/i.test(project)) return { error: 'Invalid project.' }; pj = project.toLowerCase(); }
  let sh = null; if (sheet !== undefined && sheet !== null) { if (typeof sheet !== 'object' || Array.isArray(sheet) || typeof sheet.spreadsheetId !== 'string' || typeof sheet.range !== 'string' || sheet.range.length > 120 || (sheet.values !== undefined && (!Array.isArray(sheet.values) || sheet.values.length > 100)) || (sheet.overwrite !== undefined && typeof sheet.overwrite !== 'boolean')) return { error: 'Invalid sheet.' }; sh = { spreadsheetId: sheet.spreadsheetId, range: sheet.range, ...(sheet.values ? { values: sheet.values } : {}), ...(sheet.overwrite ? { overwrite: true } : {}) }; }
  let mm = null; if (mem !== undefined && mem !== null) { if (typeof mem !== 'object' || Array.isArray(mem) || (mem.topic !== undefined && (typeof mem.topic !== 'string' || mem.topic.length > 80)) || (mem.value !== undefined && (typeof mem.value !== 'string' || mem.value.length > 500))) return { error: 'Invalid memory.' }; mm = { topic: mem.topic, value: mem.value, kind: mem.kind, forget: mem.forget === true }; }
  return { value: { project: pj, sheet: sh, structured: mm, request: request.trim(), mode, providerId, model, idempotencyKey, workspace: ws, context: context.map(c => ({ label: c.label, text: c.text })) } };
}

const send = (res, status, body) => res.status(status).json(body);
const respondTask = (res, task, extra = {}, status = 200) => send(res, status, { task: publicTask(task), agentsUsed: extra.agentsUsed || ['core'], explanation: task.explanation || extra.explanation || '', storage: getTaskStore().info, ...(extra.duplicate ? { duplicate: true } : {}) });

async function handleGet(req, res, sid) {
  const store = getTaskStore();
  const id = typeof req.query?.id === 'string' ? req.query.id : null;
  if (!id) { const tasks = await Promise.all((await store.listTasks(sid, 30)).map(t => expirePendingApprovals(store, sid, t))); return send(res, 200, { tasks: tasks.map(t => publicTask(t)), storage: store.info, workspaces: configuredWorkspaces(process.env) }); }
  if (!/^task-[0-9a-f-]{36}$/.test(id)) return send(res, 400, { error: 'Invalid task id.' });
  let t = await store.getTask(sid, id);
  if (!t) return send(res, 404, { error: 'Task not found.', code: 'not_found' });
  t = await expirePendingApprovals(store, sid, t);
  // Reload support: re-sign the SAME pending approvals (same nonce/expiry) for their owning session.
  const now = Date.now();
  t.approvalRequests = t.state === 'awaiting_approval' ? t.approvals.filter(a => a.status === 'pending' && a.expiresAt > now).map(a => ({ id: a.id, action: a.toolId, agent: a.agent, reason: a.reason, args: a.args, consequences: a.consequences, expiresAt: a.expiresAt, status: a.status, executable: true, token: reissueApprovalToken(a, sid) })) : [];
  if (t.state === 'awaiting_approval') for (const a of t.approvals) if (a.status === 'pending' && a.expiresAt <= now) a.status = 'expired';
  if (t.state !== 'awaiting_approval') t.approvalRequests = [];
  return send(res, 200, { task: publicTask(t), explanation: t.explanation || '', storage: store.info });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!['POST', 'GET'].includes(req.method)) return res.status(405).json({ error: 'Method not allowed.' });
  if (!validateRequest(req, res, 65536)) return;
  const sid = await requireSession(req, res);
  if (!sid) return;
  if (req.method === 'GET') return handleGet(req, res, sid);
  const validated = validateTaskRequest(req.body);
  if (validated.error) return res.status(400).json({ error: validated.error });
  const v = validated.value;
  if (v.workspace && !configuredWorkspaces(process.env).includes(v.workspace.id)) return res.status(400).json({ error: 'That workspace is not configured on the server.', code: 'workspace_not_configured' });

  if (v.mode === 'manual') { // fail fast: no task, no idempotency claim and no provider call when the chosen provider/model is not available
    const sel = await checkManualSelection(v.providerId, v.model);
    if (!sel.ok) return res.status(sel.status).json({ error: sel.body.error, code: sel.body.code, retryable: sel.status === 400 ? false : undefined });
  }
  const store = getTaskStore(); const now = Date.now();
  // ---- atomic idempotency claim (distributed only if the adapter is a shared store; see docs/PHASE-3.2-STORAGE.md) ----
  let claim; try { claim = await store.claim(sid, v.idempotencyKey, null, { now }); } catch (e) { const sg = await handleEngineStorageFailure({ store, owner: sid, e }); if (sg) return res.status(sg.status).json(sg.body); return res.status(503).json({ error: 'Storage is unavailable; the task was not started.', code: e.code || 'storage_unavailable', retryable: true }); }
  if (!claim.claimed) {
    const rec = claim.record;
    const prev = rec?.taskId ? await store.getTask(sid, rec.taskId) : null;
    const stale = rec?.status === 'running' && rec.leaseUntil <= now;
    if (rec?.status === 'running' && !stale) return res.status(409).json({ error: 'This task is already running.', code: 'duplicate_request' });
    if (stale || rec?.status === 'failed') {
      if (prev?.toolExecuted) return res.status(409).json({ error: 'A tool already ran for this task before it was interrupted. To avoid repeating it, start a new task.', code: 'retry_unsafe' });
      const rc = await store.reclaim(sid, v.idempotencyKey, null, { now }); // CAS: exactly one concurrent retry wins
      if (!rc.reclaimed) return res.status(409).json({ error: 'This task is already running.', code: 'duplicate_request' });
      if (prev && !store.isTerminal(prev)) await store.mutateTask(sid, prev.id, t => { t.state = 'failed'; t.history.push({ from: t.state, to: 'failed', note: 'interrupted (stale run recovered)' }); t.finalOutput = { message: 'The run was interrupted and has been recovered. Retrying.' }; }).catch(() => {});
    } else if (prev) return respondTask(res, prev, { duplicate: true });
    else return res.status(409).json({ error: 'Task record unavailable.', code: 'duplicate_request' });
  }

  const deadline = Date.now() + LIMITS.totalMs;
  const registry = createDefaultToolRegistry();
  let core, current = null, finished = false; const ref = { id: null };
  let markReady; const ready = new Promise(r => { markReady = r; });
  const onClose = () => { if (!finished && current && core) { core.cancel(current); store.mutateTask(sid, current.id, t => { if (['completed', 'failed', 'cancelled'].includes(t.state)) return false; t.state = 'cancelled'; t.history.push({ from: 'any', to: 'cancelled', note: 'client disconnected' }); }).catch(() => {}); } };
  req.on?.('close', onClose);
  const shell = { signal: undefined };
  try {
    const ac = new AbortController(); shell.signal = ac.signal;
    const invoke = makeInvoke(v, deadline, ac.signal, { registry: store.a });
    core = new Core({ invoke, registry });
    const result = await core.handle(v.request, {
      budgetTokens: LIMITS.budgetTokens, idempotencyKey: `${sid}:${v.idempotencyKey}`, untrusted: v.context, workspace: v.workspace,
      onTask: t => { current = t; ref.id = t.id; t.idemKey = v.idempotencyKey; t.project = v.project; t.routing = { mode: v.mode, providerId: v.mode === 'manual' ? v.providerId : undefined, model: v.mode === 'manual' ? v.model : undefined }; t.controller.signal.addEventListener('abort', () => ac.abort()); registerRunning(t.id, () => core.cancel(t)); store.createTask(sid, t).then(markReady, markReady); },
      requestApprovals: makeApprovalIssuer({ registry, sid }), runTool: runTool(process.env, ready, store), local: { project: v.project, sheet: v.sheet, structured: v.structured, memory: memoryFor(store), snapshotProvider: () => buildSnapshot({ store, sid }) }, shouldStop: makeShouldStop(store, sid, ref, ready, v.idempotencyKey),
      answerSimple: async q => { const r = await invoke({ agent: 'core', system: 'You are CORE of ALLROUNDER AI. Answer concisely and honestly. If unsure, say so.', prompt: q, maxTokens: 800 }); return redactSecrets(String(r.content).slice(0, LIMITS.directChars)); }
    });
    if (result.direct) {
      const t = { id: `task-${randomUUID()}`, request: redactSecrets(v.request).slice(0, 500), category: 'simple', risk: 'low', agents: ['core'], plan: [], state: 'completed', budget: { total: 0, used: 0 }, results: [], verification: [{ agent: 'core', status: 'NOT TESTED', detail: 'Direct answer; not independently verified.' }], finalOutput: { answer: result.answer }, approvals: [], warnings: result.warnings || [], audit: result.audit || [], history: [], createdAt: Date.now(), explanation: result.explanation, idemKey: v.idempotencyKey };
      await store.createTask(sid, t); await store.finish(sid, v.idempotencyKey, 'done', { taskId: t.id });
      finished = true; const body = { task: publicTask(t), agentsUsed: result.agentsUsed, explanation: result.explanation, storage: store.info };
      if (!validateTaskResponse(body)) throw new Error('Invalid internal response.'); return res.status(200).json(body);
    }
    await ready;
    const task = result.task; unregisterRunning(task.id); const c = await commitTask(store, sid, task, result.explanation);
    finished = true;
    if (!c.ok) { const stored = await store.getTask(sid, task.id); await store.finish(sid, v.idempotencyKey, 'cancelled', { taskId: task.id }); return respondTask(res, stored, { agentsUsed: ['core'] }); }
    await store.finish(sid, v.idempotencyKey, task.state === 'awaiting_approval' ? 'awaiting' : task.state === 'cancelled' ? 'cancelled' : task.state === 'failed' ? 'failed' : 'done', { taskId: task.id });
    const body = { task: publicTask(task), agentsUsed: result.agentsUsed, explanation: result.explanation, storage: store.info };
    if (!validateTaskResponse(body)) throw new Error('Invalid internal response.');
    return res.status(200).json(body);
  } catch (e) {
    finished = true; if (current) unregisterRunning(current.id);
    { const sg = await handleEngineStorageFailure({ store, owner: sid, e, taskId: current?.id || null, toolMayHaveRun: Boolean(current && (current.toolExecuted || (current.toolCalls || []).length)) }); if (sg) return res.status(sg.status).json(sg.body); } // confirmed quota exhaustion: no commit/finish attempts (they cannot be trusted), one bounded truthful pause attempt
    if (current) { try { core.engine.transition(current, 'failed', String(e.message).slice(0, 100)); } catch { current.state = 'failed'; } await ready; await commitTask(store, sid, current, 'Task failed.').catch(() => {}); }
    await store.finish(sid, v.idempotencyKey, 'failed', current ? { taskId: current.id } : {}).catch(() => {});
    const code = e.code === 'not_configured' ? 503 : e.code === 'timeout' ? 504 : e.code === 'cancelled' ? 499 : ['model_unavailable', 'provider_unavailable'].includes(e.code) ? 400 : 502;
    return res.status(code).json({ error: redactSecrets(String(e.message || 'Task failed')).slice(0, 300), code: e.code || 'task_failed', retryable: !['not_configured', 'model_unavailable', 'provider_unavailable'].includes(e.code) });
  }
}
