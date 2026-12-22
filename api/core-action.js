// POST /api/core-action — { action: 'approve' | 'reject' | 'cancel', taskId, approvalId?, token? }
// approve/reject: independent server-side validation + atomic single-use nonce consumption (api/_lib/approvals.js), then resume.
// cancel: persisted cancellation honoured by every running step (cooperative) and propagated to the provider fetch when the
// running function is reachable (same instance / same connection). See docs/PHASE-3.2-STORAGE.md for the cross-instance limits.
import { validateRequest } from './_lib/request.js';
import { requireSession } from './_lib/auth.js';
import { getTaskStore } from './_lib/task-store.js';
import { decideApproval } from './_lib/approvals.js';
import { Core, toolContext, toolEvidence, verifyResults } from '../src/lib/agents/core.js';
import { memoryFor } from './_lib/tool-exec.js';
import { handleEngineStorageFailure } from './_lib/engine-guard.js';
import { createDefaultToolRegistry } from '../src/lib/agents/default-tools.js';
import { redactSecrets, redactDeep } from '../src/lib/agents/guardian.js';
import { LIMITS, makeInvoke, publicTask, validateTaskResponse, commitTask, makeShouldStop, pendingApprovals, registerRunning, unregisterRunning, abortRunning } from './_lib/core-runner.js';

const ID_RX = /^task-[0-9a-f-]{36}$/; const AID_RX = /^apr-[0-9a-f-]{36}$/;
const out = (res, status, body) => res.status(status).json(body);
const taskBody = (store, t, extra = {}) => ({ task: publicTask(t), explanation: t.explanation || '', storage: store.info, ...extra });

async function cancel(res, store, sid, taskId) {
  const r = await store.mutateTask(sid, taskId, t => {
    if (['completed', 'failed', 'cancelled'].includes(t.state)) return false;
    t.history.push({ from: t.state, to: 'cancelled', note: 'user' }); t.state = 'cancelled'; t.cancelReason = 'user';
    for (const a of t.approvals || []) if (a.status === 'pending') a.status = 'cancelled';
    t.resume = null; t.finalOutput = { message: 'Cancelled by you. Nothing further will run.' };
  }).catch(e => (e.code === 'not_found' ? null : Promise.reject(e)));
  if (!r) return out(res, 404, { error: 'Task not found.', code: 'not_found' });
  if (r.ok) abortRunning(taskId); // same-instance: abort the in-flight provider request now
  const t = await store.getTask(sid, taskId);
  if (!r.ok) return out(res, t.state === 'cancelled' ? 200 : 409, { ...taskBody(store, t), ...(t.state === 'cancelled' ? { alreadyCancelled: true } : { code: 'already_finished', error: `Task already ${t.state}; it was not changed.` }) });
  if (t.idemKey) await store.finish(sid, t.idemKey, 'cancelled', { taskId });
  return out(res, 200, taskBody(store, t));
}

async function resumeIfReady(req, res, store, sid, taskId, now) {
  // Expire stale pending approvals, then try to atomically move awaiting_approval -> running (only ONE caller can win).
  let decision = null;
  const claim = await store.mutateTask(sid, taskId, t => {
    if (t.state !== 'awaiting_approval') return false;
    for (const a of t.approvals) if (a.status === 'pending' && a.expiresAt <= now) a.status = 'expired';
    if (pendingApprovals(t).length) return false;
    const usable = (t.resume?.approvedOk || 0) > 0; // rejecting every requested action stops the task; auto-run list results alone do not continue it
    if (!usable) {
      const consumed = t.approvals.some(a => a.status === 'consumed');
      t.history.push({ from: t.state, to: 'blocked', note: consumed ? 'approved action failed' : 'rejected' }); t.state = 'blocked';
      if (consumed) { t.verification = verifyResults({ results: t.results || [], toolCalls: t.toolCalls || [] }); t.finalOutput = { message: `The approved action failed, so the task could not continue: ${(t.toolCalls || []).filter(x => x.status === 'error').map(x => x.error).join('; ').slice(0, 200)}` }; }
      else t.finalOutput = { message: 'You rejected the requested action(s). Nothing was run.' };
      t.resume = null; decision = 'blocked'; return true;
    }
    t.history.push({ from: t.state, to: 'running', note: 'approvals resolved' }); t.state = 'running'; t.lease = { until: now + 70000 }; decision = 'run'; return true;
  });
  const t = await store.getTask(sid, taskId);
  if (!claim.ok || decision !== 'run') { if (decision === 'blocked' && t.idemKey) await store.finish(sid, t.idemKey, 'done', { taskId }); return out(res, 200, taskBody(store, t)); }

  const routing = t.routing || { mode: 'auto' };
  const ac = new AbortController(); const deadline = Date.now() + LIMITS.totalMs;
  const core = new Core({ invoke: makeInvoke({ mode: routing.mode || 'auto', providerId: routing.providerId, model: routing.model }, deadline, ac.signal, { registry: store.a }), registry: createDefaultToolRegistry() });
  const task = core.engine.adopt(t); task.controller.signal.addEventListener('abort', () => ac.abort()); registerRunning(taskId, () => core.cancel(task));
  let finished = false;
  req.on?.('close', () => { if (!finished) { core.cancel(task); store.mutateTask(sid, taskId, s => { if (['completed', 'failed', 'cancelled'].includes(s.state)) return false; s.state = 'cancelled'; s.history.push({ from: 'any', to: 'cancelled', note: 'client disconnected' }); }).catch(() => {}); } });
  if (t.idemKey) await store.finish(sid, t.idemKey, 'running', { taskId });
  try {
    const result = await core.resume(task, { untrusted: t.resume?.untrusted || [], toolContexts: t.resume?.toolResults || [], toolData: t.resume?.toolData || [], local: { memory: memoryFor(store), project: t.project || null }, shouldStop: makeShouldStop(store, sid, { id: taskId }, Promise.resolve(), t.idemKey) });
    finished = true; unregisterRunning(taskId);
    const c = await commitTask(store, sid, task, result.explanation);
    const final = c.ok ? task : await store.getTask(sid, taskId);
    if (t.idemKey) await store.finish(sid, t.idemKey, final.state === 'failed' ? 'failed' : final.state === 'cancelled' ? 'cancelled' : 'done', { taskId });
    const body = taskBody(store, final, { agentsUsed: result.agentsUsed });
    if (!validateTaskResponse(body)) throw new Error('Invalid internal response.');
    return out(res, 200, body);
  } catch (e) {
    finished = true; unregisterRunning(taskId);
    { const sg = await handleEngineStorageFailure({ store, owner: sid, e, taskId, toolMayHaveRun: Boolean(task.toolExecuted || (task.toolCalls || []).length) }); if (sg) return out(res, sg.status, sg.body); }
    try { core.engine.transition(task, 'failed', String(e.message).slice(0, 100)); } catch { task.state = 'failed'; }
    await commitTask(store, sid, task, 'Task failed.').catch(() => {});
    if (t.idemKey) await store.finish(sid, t.idemKey, 'failed', { taskId }).catch(() => {});
    return out(res, e.code === 'not_configured' ? 503 : e.code === 'timeout' ? 504 : 502, { error: redactSecrets(String(e.message || 'Task failed')).slice(0, 300), code: e.code || 'task_failed' });
  }
}

export default async function handler(req, res) {
  try { return await handleAction(req, res); }
  catch (e) { // storage failures outside the resume path (claim, approval decision, recording a tool outcome)
    if (res.headersSent) return;
    const sg = await handleEngineStorageFailure({ store: getTaskStore(), owner: req.__sid || null, e, taskId: req.body?.taskId && typeof req.body.taskId === 'string' ? req.body.taskId : null, toolMayHaveRun: req.__toolRan === true });
    if (sg) return res.status(sg.status).json(sg.body);
    return res.status(e.status || 500).json({ error: e.code && String(e.code).startsWith('storage_') ? 'Storage is unavailable; the action could not be recorded.' : 'Action failed.', code: e.code || 'action_failed', ...(e.outcomeUncertain || req.__toolRan ? { uncertainSideEffect: req.__toolRan === true } : {}) });
  }
}
async function handleAction(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  if (!validateRequest(req, res, 8192)) return;
  const sid = await requireSession(req, res);
  if (!sid) return; req.__sid = sid;
  const b = req.body;
  if (!b || typeof b !== 'object' || Array.isArray(b) || !['approve', 'reject', 'cancel'].includes(b.action) || typeof b.taskId !== 'string' || !ID_RX.test(b.taskId)) return res.status(400).json({ error: 'Invalid request.' });
  const store = getTaskStore(); const now = Date.now();
  if (b.action === 'cancel') return cancel(res, store, sid, b.taskId);
  if (typeof b.approvalId !== 'string' || !AID_RX.test(b.approvalId) || (b.action === 'approve' && (typeof b.token !== 'string' || b.token.length > 2048))) return res.status(400).json({ error: 'Invalid request.' });

  const ac = new AbortController(); req.on?.('close', () => ac.abort());
  const registry = createDefaultToolRegistry();
  const d = await decideApproval({ store, registry, sid, taskId: b.taskId, approvalId: b.approvalId, decision: b.action === 'approve' ? 'approve' : 'reject', token: b.token, now, env: process.env, signal: ac.signal });
  if (d.status !== 200) return out(res, d.status, { error: d.error, code: d.code });
  req.__toolRan = !d.rejected; // an approved tool has now executed: if recording its outcome fails, the side effect is UNCERTAIN and must never be replayed

  // Record the outcome on the task. If the task was cancelled in the meantime, the result is discarded (not used).
  const rec = await store.mutateTask(sid, b.taskId, t => {
    if (t.state !== 'awaiting_approval') return false;
    const a = t.approvals.find(x => x.id === b.approvalId); t.toolCalls = t.toolCalls || [];
    if (d.rejected) t.toolCalls.push({ toolId: a.toolId, status: 'rejected' });
    else { t.toolCalls.push({ toolId: d.rec.toolId, status: d.toolError ? 'error' : 'ok', ...(d.toolError ? { error: d.toolError.message } : { evidence: toolEvidence(d.toolResult) }) }); if (!d.toolError) { t.resume = t.resume || { untrusted: [], toolResults: [] }; t.resume.toolResults.push(toolContext(d.toolResult)); t.resume.toolData = [...(t.resume.toolData || []), redactDeep(d.toolResult)].slice(-5); t.resume.approvedOk = (t.resume.approvedOk || 0) + 1; } }
  });
  if (!rec.ok) { const t = await store.getTask(sid, b.taskId); return out(res, 409, { ...taskBody(store, t), error: 'The task changed before the result could be used (for example it was cancelled).', code: 'task_changed' }); }
  return resumeIfReady(req, res, store, sid, b.taskId, now);
}
