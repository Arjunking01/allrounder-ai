// Central permission gateway: EVERY tool call passes through authorize(). No agent can bypass it.
import { containsSecret, pathAllowed } from './guardian.js';
export const LEVELS = Object.freeze({ PUBLIC_READ: 0, USER_DATA: 1, REVERSIBLE_WRITE: 2, EXTERNAL_OR_SENSITIVE: 3, HIGH_IMPACT: 4 });
const REQUIRED = ['id', 'purpose', 'level', 'dataAccessed', 'modifies', 'external', 'reversible'];
export class ToolRegistry {
  #tools = new Map();
  register(tool) {
    for (const k of REQUIRED) if (tool[k] === undefined) throw new Error(`Tool ${tool.id || '?'} missing declaration: ${k}`);
    if (!Number.isInteger(tool.level) || tool.level < 0 || tool.level > 4) throw new Error('Invalid permission level.');
    // Minimum level implied by declared properties (a tool cannot under-declare its risk).
    const floor = !tool.reversible ? 4 : tool.external && tool.modifies ? 3 : tool.modifies ? 2 : 0;
    if (tool.level < floor) throw new Error(`Tool ${tool.id} under-declares its level (needs >= ${floor}).`);
    this.#tools.set(tool.id, Object.freeze({ ...tool, enabled: tool.enabled !== false }));
    return this;
  }
  get(id) { return this.#tools.get(id); }
  list() { return [...this.#tools.values()]; }
}
export const fingerprint = (toolId, args) => `${toolId}:${JSON.stringify(args, Object.keys(args || {}).sort())}`;
/** Approval record bound to one exact action, single use, time-limited. */
export function createApproval(toolId, args, { now = Date.now(), ttlMs = 120000, level4Phrase } = {}) {
  return { fingerprint: fingerprint(toolId, args), expiresAt: now + ttlMs, used: false, level4Phrase: level4Phrase || null };
}
export function describeAction(tool, args) {
  return { action: tool.purpose, tool: tool.id, informationAccessed: tool.dataAccessed, sentExternally: tool.external ? args : null, modifiesData: tool.modifies, reversible: tool.reversible, consequences: tool.consequences || (tool.modifies ? 'Changes data.' : 'Reads only; nothing is modified.'), level: tool.level, options: ['Approve', 'Cancel'] };
}
export function authorize(registry, call, ctx = {}) {
  const { now = Date.now(), approvals = [], grantedRoots = [], disabledTools = [] } = ctx;
  const tool = registry.get(call.toolId);
  const deny = (reason, extra = {}) => ({ allowed: false, reason, ...extra });
  if (!tool) return deny('unknown_tool');
  if (!tool.enabled || disabledTools.includes(tool.id)) return deny('tool_disabled');
  if (tool.unavailableReason) return deny('integration_unavailable', { detail: tool.unavailableReason });
  let args = call.args || {};
  // Tool-declared strict validation (normalises args; the normalised args are what is approved and executed).
  if (tool.validateArgs) { const v = tool.validateArgs(args); if (v.error) return deny('invalid_arguments', { detail: v.error }); args = v.value; }
  // Workspace-scoped tools only run inside the workspace the task was explicitly granted.
  if (tool.requiresWorkspace && (!ctx.workspaceId || args.workspace !== ctx.workspaceId)) return deny('workspace_not_granted');
  if (tool.level >= 1 && containsSecret(JSON.stringify(args)) && tool.external) return deny('secret_in_external_payload');
  if (tool.pathArg && !pathAllowed(args[tool.pathArg], grantedRoots)) return deny('path_outside_granted_scope');
  if (tool.level <= 1) return { allowed: true, level: tool.level, args };
  if (tool.level === 2 && ctx.scopedPermissions?.includes(tool.id)) return { allowed: true, level: 2, args };
  const fp = fingerprint(tool.id, args);
  const approval = approvals.find(a => a.fingerprint === fp && !a.used && a.expiresAt > now);
  if (!approval) return deny('approval_required', { args, approvalRequest: describeAction(tool, args) });
  if (tool.level === 4 && approval.level4Phrase !== `CONFIRM ${tool.id}`) return deny('explicit_confirmation_required', { approvalRequest: describeAction(tool, args) });
  approval.used = true; // consumed: cannot be replayed
  return { allowed: true, level: tool.level, approvalConsumed: true, args };
}
