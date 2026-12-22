// Single-use approval lifecycle: request -> (approve | reject) -> verify -> atomic nonce consume -> gateway -> execute -> audit.
import { randomUUID } from 'node:crypto';
import { issueApprovalToken, verifyApprovalToken } from './approval-token.js';
import { authorize, createApproval, fingerprint } from '../../src/lib/agents/gateway.js';
import { executeTool } from './tool-exec.js';

export const APPROVAL_TTL_MS = 120000;
export const permissionScope = (tool, args) => `${tool.id}@${args.workspace ?? args.spreadsheetId ?? args.project}`;

/** Build a pending approval record (stored with the task) and the one-time token (returned to the client only, never stored). */
export function requestApproval({ registry, sid, task, toolId, args, agent, reason, now = Date.now(), ttlMs = APPROVAL_TTL_MS }) {
  const tool = registry.get(toolId);
  const gate = authorize(registry, { toolId, args }, { workspaceId: args?.workspace });
  if (gate.allowed) return { error: 'no_approval_needed' };
  if (gate.reason !== 'approval_required') return { error: gate.reason, detail: gate.detail };
  const id = `apr-${randomUUID()}`; const scope = permissionScope(tool, gate.args);
  const token = issueApprovalToken({ sid, toolId, args: gate.args, taskId: task.id, scope, approvalId: id, now, ttlMs });
  const nonce = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString()).n;
  const record = { id, taskId: task.id, toolId, args: gate.args, agent, reason: String(reason).slice(0, 200), consequences: gate.approvalRequest.consequences, scope, expiresAt: now + ttlMs, status: 'pending', nonce };
  return { record, token };
}
/** Client-safe view (token included only at issue time). */
export const publicApproval = (rec, token) => ({ id: rec.id, action: rec.toolId, agent: rec.agent, reason: rec.reason, args: rec.args, consequences: rec.consequences, expiresAt: rec.expiresAt, status: rec.status, reversible: true, executable: rec.status === 'pending', ...(token ? { token } : {}) });

/**
 * Decide on an approval. Order is security-relevant: every check that needs no state change runs BEFORE the nonce is consumed;
 * the nonce is consumed atomically BEFORE execution; execution runs only through the gateway with the exact approved args.
 */
export async function decideApproval({ store, registry, sid, taskId, approvalId, decision, token, now = Date.now(), env = process.env, signal }) {
  const task = await store.getTask(sid, taskId);
  if (!task) return { status: 404, code: 'not_found', error: 'Task not found.' };          // wrong owner looks identical to missing
  const rec = (task.approvals || []).find(a => a.id === approvalId);
  if (!rec) return { status: 404, code: 'not_found', error: 'Approval not found.' };
  if (task.state === 'cancelled') return { status: 409, code: 'task_cancelled', error: 'The task was cancelled; this approval can no longer be used.' };
  if (task.state !== 'awaiting_approval') return { status: 409, code: 'task_not_awaiting_approval', error: `Task is ${task.state}.` };
  if (rec.status !== 'pending') return { status: 409, code: `approval_${rec.status}`, error: `This approval is already ${rec.status}.` };

  if (decision === 'reject') {
    const out = await store.mutateTask(sid, taskId, t => { const a = t.approvals.find(x => x.id === approvalId); if (!a || a.status !== 'pending' || t.state !== 'awaiting_approval') return false; a.status = 'rejected'; return true; });
    if (!out.ok) return { status: 409, code: 'approval_not_pending', error: 'This approval is no longer pending.' };
    await store.consumeNonce(rec.nonce, { taskId, toolId: rec.toolId, outcome: 'rejected' }, { now }); // a rejected token can never be approved later
    return { status: 200, rejected: true };
  }
  if (decision !== 'approve') return { status: 400, code: 'invalid_decision', error: 'decision must be approve or reject.' };

  if (rec.expiresAt <= now) {
    await store.mutateTask(sid, taskId, t => { const a = t.approvals.find(x => x.id === approvalId); if (a?.status !== 'pending') return false; a.status = 'expired'; if (!t.approvals.some(x => x.status === 'pending') && t.state === 'awaiting_approval') { t.history.push({ from: 'awaiting_approval', to: 'blocked', note: 'approval expired' }); t.state = 'blocked'; t.resume = null; t.finalOutput = { message: 'The approval expired before you decided. Nothing was run. Start a new task to try again.' }; } return true; });
    return { status: 410, code: 'expired', error: 'This approval expired. Nothing was run.' };
  }
  // Verify against the SERVER-HELD action (tool/args from the stored record), never against client-supplied args.
  const v = verifyApprovalToken(token, { sid, toolId: rec.toolId, args: rec.args, taskId, scope: rec.scope, approvalId, now });
  if (!v.ok) return { status: 403, code: v.reason, error: 'Approval could not be verified. Nothing was run.' };
  if (v.nonce !== rec.nonce) return { status: 403, code: 'nonce_mismatch', error: 'Approval could not be verified. Nothing was run.' };

  // Gateway check BEFORE consuming (a denied call must not burn the approval).
  const call = { toolId: rec.toolId, args: rec.args };
  const gctx = { workspaceId: rec.args.workspace, approvals: [createApproval(rec.toolId, rec.args, { now, ttlMs: 60000 })], now };
  const gate = authorize(registry, call, gctx);
  if (!gate.allowed) return { status: 403, code: gate.reason, error: 'The permission gateway denied this action.' };

  const c = await store.consumeNonce(rec.nonce, { taskId, toolId: rec.toolId, outcome: 'consumed' }, { now });
  if (!c.consumed) return { status: 409, code: 'approval_replayed', error: 'This approval was already used.' };
  const mark = await store.mutateTask(sid, taskId, t => { const a = t.approvals.find(x => x.id === approvalId); if (!a || a.status !== 'pending' || t.state !== 'awaiting_approval') return false; a.status = 'consumed'; t.toolExecuted = true; return true; });
  if (!mark.ok) return { status: 409, code: 'task_changed', error: 'The task changed before execution (for example it was cancelled). Nothing was run.' };

  let toolResult = null, toolError = null;
  try { toolResult = await executeTool(rec.toolId, gate.args, { env, signal, store, provenance: { taskId, approvalId } }); }
  catch (e) { toolError = { code: e.code || 'tool_error', message: String(e.message).slice(0, 200) }; }
  return { status: 200, approved: true, rec, task, toolResult, toolError, audit: { approvalId, toolId: rec.toolId, taskId, outcome: toolError ? 'tool_error' : 'executed', at: now } };
}
export { fingerprint };
