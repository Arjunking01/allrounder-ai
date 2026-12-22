// Pure client logic for the CORE workspace (testable without a DOM).
export const newIdempotencyKey = () => `k-${globalThis.crypto.randomUUID()}`;
export const HISTORY_LIMIT = 30;
const ERRORS = { expired: 'This approval expired. Nothing was run.', approval_replayed: 'This approval was already used.', task_cancelled: 'The task was cancelled; the approval can no longer be used.', retry_unsafe: 'A tool already ran before this task was interrupted; start a new task instead of retrying.', workspace_not_configured: 'That workspace is not configured on the server.', not_found: 'That task was not found.', not_configured: 'No AI provider is configured on the server, so CORE cannot run. Add a gateway in the server environment variables.', duplicate_request: 'This task is already running.', session_required: 'Please sign in again.', session_verification_unavailable: 'Your session could not be verified right now. Nothing was run and you are still signed in. Your task text is kept; try again in a moment.', timeout: 'The task hit its time limit.', model_unavailable: 'That model is not available from the selected provider right now. Nothing was run and no other model was tried. Refresh the model list or pick another model.', provider_unavailable: 'That provider is not configured on the server. Nothing was run.', approval_expired: 'This approval expired. Nothing was run.', provider_exhausted: 'All eligible models failed (quota, availability or timeout). Your task text is kept; try again later.' };
export async function submitCoreTask(fetchImpl, { request, context = [], mode = 'auto', providerId, model, workspace }, { signal, key = newIdempotencyKey() } = {}) {
  const r = await fetchImpl('/api/core-task', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request, context, mode, providerId, model, idempotencyKey: key, ...(workspace ? { workspace } : {}) }), signal });
  let data = null; try { data = await r.json(); } catch { /* non-JSON */ }
  if (!r.ok) throw Object.assign(new Error(ERRORS[data?.code] || data?.error || `Request failed (${r.status}).`), { code: data?.code, status: r.status, retryable: data?.retryable });
  if (!data?.task?.id || !data.task.state) throw new Error('The server returned an invalid response.');
  return data;
}
const LABELS = { created: 'Created', planned: 'Planned', awaiting_approval: 'Needs approval', running: 'Running', verifying: 'Verifying', completed: 'Completed', blocked: 'Blocked', failed: 'Failed', cancelled: 'Cancelled', requires_user_input: 'Needs your input' };
export function taskView(task) {
  const results = new Map((task.results || []).map(r => [r.agent, r]));
  return {
    id: task.id, label: LABELS[task.state] || task.state, state: task.state,
    canCancel: ['created', 'planned', 'awaiting_approval', 'running', 'verifying'].includes(task.state),
    agents: (task.agents || []).map(id => ({ id, status: results.get(id)?.status || (id === 'verification' && ['completed', 'failed'].includes(task.state) ? 'done' : task.state === 'blocked' ? 'not run' : 'pending'), error: results.get(id)?.error || '' })),
    verification: (task.verification || []).map(v => `${v.agent}: ${v.status}`),
    approvals: (task.approvalRequests || []).length,
    message: task.finalOutput?.message || task.finalOutput?.answer || ''
  };
}
export function approvalView(req, now = Date.now()) {
  const expired = !req || !req.expiresAt || req.expiresAt <= now;
  return { action: req?.action, agent: req?.agent, reason: req?.reason, args: req?.args ?? null, consequences: req?.consequences || 'Unknown', reversible: req?.reversible, expired, secondsLeft: expired ? 0 : Math.ceil((req.expiresAt - now) / 1000), approveEnabled: !expired && Boolean(req?.executable) && (req?.status === undefined || req.status === 'pending'), status: req?.status || 'pending' };
}
export function loadHistory(storage, key = 'arai_core_tasks') { try { const v = JSON.parse(storage.getItem(key)); return Array.isArray(v) ? v.filter(t => t && typeof t.id === 'string').slice(0, HISTORY_LIMIT) : []; } catch { return []; } }
export function saveHistory(storage, tasks, key = 'arai_core_tasks') {
  const slim = tasks.slice(0, HISTORY_LIMIT).map(t => ({ id: t.id, request: String(t.request).slice(0, 300), category: t.category, state: t.state, agents: t.agents, verification: t.verification, finalOutput: JSON.stringify(t.finalOutput ?? null).length > 20000 ? { message: 'Result too large to store; re-run to view.' } : t.finalOutput, results: (t.results || []).map(r => ({ agent: r.agent, status: r.status, error: r.error })), createdAt: t.createdAt }));
  try { storage.setItem(key, JSON.stringify(slim)); return true; } catch { return false; }
}

async function json(r) { try { return await r.json(); } catch { return null; } }
const fail = (r, d) => Object.assign(new Error(ERRORS[d?.code] || d?.error || `Request failed (${r.status}).`), { code: d?.code, status: r.status, data: d });
/** Server-side task list (the source of truth; the browser keeps no durable copy). */
export async function fetchTasks(fetchImpl, { signal } = {}) { const r = await fetchImpl('/api/core-task', { signal }); const d = await json(r); if (!r.ok) throw fail(r, d); return { tasks: Array.isArray(d?.tasks) ? d.tasks : [], storage: d?.storage || null, workspaces: Array.isArray(d?.workspaces) ? d.workspaces : [] }; }
/** Fetch one task; for tasks awaiting approval the server re-signs the same pending approvals (needed after a reload). */
export async function fetchTask(fetchImpl, id, { signal } = {}) { const r = await fetchImpl(`/api/core-task?id=${encodeURIComponent(id)}`, { signal }); const d = await json(r); if (!r.ok) throw fail(r, d); return d; }
/** approve | reject | cancel. The SERVER validates and consumes the approval; the UI never decides. */
export async function coreAction(fetchImpl, body, { signal } = {}) { const r = await fetchImpl('/api/core-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal }); const d = await json(r); if (!r.ok) throw fail(r, d); return d; }
export const parseFiles = text => String(text || '').split(/[\n,]/).map(s => s.trim()).filter(Boolean).slice(0, 5);

/** Provider/model catalogue from /api/models (the same catalogue used by normal chat). Never invents providers or models. */
export async function fetchModelCatalogue(fetchImpl, { signal } = {}) {
  const r = await fetchImpl('/api/models', { signal }); const d = await json(r); if (!r.ok) throw fail(r, d);
  return (Array.isArray(d?.providers) ? d.providers : []).filter(p => p && typeof p.id === 'string').map(p => ({ id: p.id, name: String(p.name || p.id), models: Array.isArray(p.models) ? p.models.filter(m => typeof m === 'string') : [], verified: Boolean(p.verified) }));
}
/**
 * Turn the UI routing choice into the exact request fields. Manual mode requires a provider AND a model that exist in the loaded
 * catalogue; it never picks a default for the user and never falls back to auto.
 */
export function routingSelection({ mode = 'auto', providerId = '', model = '' } = {}, providers = []) {
  if (mode === 'auto') return { ok: true, fields: { mode: 'auto' }, label: 'Smart auto routing' };
  if (mode !== 'manual') return { ok: false, error: 'Unknown routing mode.' };
  const p = providers.find(x => x.id === providerId);
  if (!providerId || !p) return { ok: false, error: 'Choose a provider from the list, or switch to Smart auto.' };
  if (!model || !p.models.includes(model)) return { ok: false, error: 'Choose a model offered by that provider, or switch to Smart auto.' };
  return { ok: true, fields: { mode: 'manual', providerId, model }, label: `${p.name} · ${model} (manual — no substitution)` };
}
/** Keep the chosen provider/model across a catalogue refresh only while it still exists; otherwise clear the model (never silently swap it). */
export function reconcileSelection({ providerId, model }, providers) {
  const p = providers.find(x => x.id === providerId);
  if (!p) return { providerId: providers[0]?.id || '', model: '', notice: providerId ? 'The selected provider is no longer available.' : '' };
  if (model && !p.models.includes(model)) return { providerId, model: '', notice: `Model “${model}” is no longer listed; choose another.` };
  return { providerId, model, notice: '' };
}
