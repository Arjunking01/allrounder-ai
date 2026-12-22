// Shared server helpers for the CORE endpoints (core-task, core-action).
import { AGENT_NEEDS } from './model-router.js';
import { runInference } from './inference.js';
import { serializeTask } from './task-store.js';
import { publicApproval, requestApproval } from './approvals.js';
import { issueApprovalToken } from './approval-token.js';
import { executeTool } from './tool-exec.js';
import { redactDeep } from '../../src/lib/agents/guardian.js';

export const LIMITS = Object.freeze({ request: 4000, contextItems: 3, contextText: 8000, contextTotal: 16000, totalMs: 50000, budgetTokens: 12000, directChars: 6000, workspaceFiles: 5 });
export const STATES = ['created', 'planned', 'awaiting_approval', 'running', 'verifying', 'completed', 'blocked', 'failed', 'cancelled', 'requires_user_input'];

/** Provider call bound to the task's AbortSignal AND deadline. Same shared routing as /api/chat (api/_lib/inference.js). */
export function makeInvoke(v, deadline, taskSignal, { registry = null } = {}) {
  const used = new Map(); // agent → "provider\u0000model" actually used (reviewer independence)
  return async ({ agent, system, prompt, maxTokens, signal }) => {
    const needs = AGENT_NEEDS[agent] || {}; const avoid = needs.independent ? [...used.entries()].filter(([a]) => a !== agent).map(([, key]) => key) : [];
    if (deadline - Date.now() < 3000) throw Object.assign(new Error('Task time limit reached.'), { code: 'timeout' });
    const s = signal && taskSignal ? (AbortSignal.any ? AbortSignal.any([signal, taskSignal]) : signal) : signal || taskSignal;
    const r = await runInference({ messages: [{ role: 'system', content: system }, { role: 'user', content: prompt.slice(0, 19000) }], mode: v.mode, providerId: v.providerId, model: v.model, temperature: 0.2, maxTokens, deadline, signal: s, registry, requires: needs.requires || [], prefers: needs.prefers || [], avoid });
    if (r.status === 499) throw Object.assign(new Error('Task cancelled.'), { code: 'cancelled' });
    if (r.body?.code === 'storage_quota_exhausted') throw Object.assign(new Error('Storage quota exhausted.'), { code: 'storage_quota_exhausted', status: 503 });
    if (r.status !== 200) throw Object.assign(new Error(String(r.body?.error || 'Provider error').slice(0, 300)), { code: r.body?.code === 'no_verified_model' ? 'no_verified_model' : r.status === 503 ? 'not_configured' : r.status === 400 ? (r.body?.code === 'model_unavailable' ? 'model_unavailable' : 'provider_unavailable') : 'provider_exhausted' });
    if (r.body.providerId && r.body.model) used.set(agent, `${r.body.providerId}\u0000${r.body.model}`);
    const independent = needs.independent && avoid.length ? !avoid.includes(`${r.body.providerId}\u0000${r.body.model}`) : null;
    return { content: r.body.content, usage: r.body.usage, provider: r.body.provider, model: r.body.model, routingDecision: r.body.routingDecision || null, independent };
  };
}

export const pendingApprovals = task => (task.approvals || []).filter(a => a.status === 'pending');
export function publicTask(task, extra = {}) {
  const live = task.approvalRequests?.length ? task.approvalRequests : null; // immediate response only: carries one-time tokens
  const views = live || (task.approvals || []).map(a => publicApproval(a));
  const tokens = Object.fromEntries((live || []).filter(a => a.token).map(a => [a.id, a.token]));
  const out = redactDeep({ id: task.id, request: String(task.request).slice(0, 500), category: task.category, risk: task.risk, agents: task.agents, plan: task.plan, state: task.state, budget: task.budget, results: (task.results || []).map(r => ({ agent: r.agent, status: r.status, error: r.error })), verification: task.verification || [], finalOutput: task.finalOutput, approvalRequests: views.map(({ token, ...rest }) => rest), toolCalls: (task.toolCalls || []).map(t => ({ toolId: t.toolId, status: t.status, error: t.error, evidence: t.evidence })), audit: (task.audit || []).slice(-20), report: task.report || null, waves: task.waves || [], corrections: task.corrections || [], understanding: task.understanding || null, workspace: task.workspace || null, routing: task.routing || null, warnings: task.warnings || [], history: task.history, createdAt: task.createdAt, explanation: task.explanation || undefined, ...extra });
  out.approvalRequests = out.approvalRequests.map(a => (tokens[a.id] ? { ...a, token: tokens[a.id] } : a)); // tokens are attached AFTER redaction so they can never be altered by it
  return out;
}
export function validateTaskResponse(r) {
  return Boolean(r && typeof r.task?.id === 'string' && STATES.includes(r.task.state) && Array.isArray(r.task.agents) && typeof r.explanation === 'string' && JSON.stringify(r).length < 200000);
}

/** Persist a task snapshot. NEVER overwrites a cancelled or already-finalised task with a different outcome. */
export async function commitTask(store, sid, task, explanation) {
  task.explanation = explanation ?? task.explanation;
  return store.mutateTask(sid, task.id, stored => {
    if (stored.state === 'cancelled' && task.state !== 'cancelled') return false;
    if (['completed', 'failed'].includes(stored.state) && stored.state !== task.state) return false;
    Object.assign(stored, serializeTask(task));
  });
}
/** Cooperative cancellation check used between every agent/tool step; also renews the idempotency lease. */
export const makeShouldStop = (store, sid, taskIdRef, ready, idemKey) => async () => {
  await ready; const t = taskIdRef.id ? await store.getTask(sid, taskIdRef.id) : null;
  if (idemKey) await store.renewLease(sid, idemKey);
  return Boolean(t && t.state === 'cancelled');
};
export function makeApprovalIssuer({ registry, sid }) {
  return (task, pending) => pending.map(p => {
    const r = requestApproval({ registry, sid, task, toolId: p.toolId, args: p.args, agent: p.agent, reason: `${p.agent} needs this to answer your request.` });
    if (r.error) throw Object.assign(new Error(`Approval could not be requested: ${r.error}`), { code: 'approval_unavailable' });
    return { record: r.record, view: publicApproval(r.record, r.token) };
  });
}
/** Re-sign the SAME approval (same nonce/expiry) for its owning session, e.g. after a page reload. */
export function reissueApprovalToken(rec, sid) {
  return issueApprovalToken({ sid, toolId: rec.toolId, args: rec.args, taskId: rec.taskId, scope: rec.scope, approvalId: rec.id, nonce: rec.nonce, expiresAt: rec.expiresAt });
}
export const runTool = (env, ready, store) => async (toolId, args, signal) => { await ready; return executeTool(toolId, args, { env, signal, store }); };

// Same-instance abort registry: lets /api/core-action cancel reach a task running in THIS process (aborts the provider fetch).
// Across instances only the persisted cancelled state exists, honoured cooperatively between steps. See docs/PHASE-3.2-STORAGE.md.
const RUNNING = new Map();
export const registerRunning = (taskId, cancelFn) => { RUNNING.set(taskId, cancelFn); if (RUNNING.size > 500) RUNNING.delete(RUNNING.keys().next().value); };
export const unregisterRunning = taskId => RUNNING.delete(taskId);
export const abortRunning = taskId => { const f = RUNNING.get(taskId); if (!f) return false; try { f(); } catch { /* ignore */ } return true; };

/**
 * Lazy approval expiry (no background job exists in the target environment, so expiry is applied whenever a task is read or acted on).
 * A pending approval past its expiresAt becomes 'expired'. If nothing pending remains the task becomes 'blocked' with an explicit message,
 * so a stale approval card can never stay actionable after reload. decideApproval independently refuses expired approvals.
 * Returns the (possibly updated) task.
 */
export async function expirePendingApprovals(store, sid, task, now = Date.now()) {
  if (!task || task.state !== 'awaiting_approval' || !(task.approvals || []).some(a => a.status === 'pending' && a.expiresAt <= now)) return task;
  let changed = false;
  try {
    await store.mutateTask(sid, task.id, t => {
      if (t.state !== 'awaiting_approval') return false;
      for (const a of t.approvals) if (a.status === 'pending' && a.expiresAt <= now) { a.status = 'expired'; changed = true; }
      if (!changed) return false;
      if (!pendingApprovals(t).length) {
        t.history.push({ from: 'awaiting_approval', to: 'blocked', note: 'approval expired' }); t.state = 'blocked'; t.resume = null;
        t.finalOutput = { message: 'The approval expired before you decided. Nothing was run. Start a new task to try again.' };
      }
      return true;
    });
    if (changed && task.idemKey) await store.finish(sid, task.idemKey, 'done', { taskId: task.id });
  } catch { /* a concurrent update wins; the read below shows the truth */ }
  return (await store.getTask(sid, task.id)) || task;
}
