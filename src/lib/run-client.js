// Browser-side client + view-model for orchestration runs, notifications and skills. No React here, so it is unit-testable.
// EVERY value shown in the UI is derived from a server `run` object (persisted state); nothing is simulated or estimated here.
export const runApi = (api, id, workspaceId) => ({
  create: (planId, objective, title, limits, mode) => api.act({ action: 'run_create', id, workspaceId, planId, objective, title, limits, ...(mode ? { mode } : {}) }),
  reconcile: () => api.act({ action: 'run_reconcile', id }), plan: runId => api.act({ action: 'run_plan', id, runId }), step: runId => api.act({ action: 'run_step', id, runId }), status: runId => api.act({ action: 'run_status', id, runId }), list: () => api.act({ action: 'run_list', id, workspaceId }),
  pause: runId => api.act({ action: 'run_pause', id, runId }), resume: runId => api.act({ action: 'run_resume', id, runId }), cancel: runId => api.act({ action: 'run_cancel', id, runId }),
  preview: runId => api.act({ action: 'run_preview_edits', id, runId }), apply: (runId, expected) => api.act({ action: 'run_apply_edits', id, runId, confirm: true, expected }),
  requestDeploy: runId => api.act({ action: 'run_request_deploy', id, runId, confirm: true })
});
export const notificationApi = api => ({ list: (unreadOnly = false) => api.act({ action: 'notifications_list', unreadOnly }), ack: ids => api.act({ action: 'notifications_ack', ids }) });
export const skillApi = api => ({ list: () => api.act({ action: 'skills_list' }), read: skillId => api.act({ action: 'skills_read', skillId }), search: (query, taskKind) => api.act({ action: 'skills_search', query, taskKind }) });
export const bridgeApi = api => ({ list: () => api.act({ action: 'bridge_list' }), enqueue: (bridgeAction, args, confirm = false) => api.act({ action: 'bridge_enqueue', bridgeAction, args, confirm }), cancel: jobId => api.act({ action: 'bridge_cancel', jobId }) });

export const STATE_TEXT = { created: 'Created — not planned yet', planning: 'Planning', planned: 'Planned — ready to run', running: 'Running', waiting_external_service: 'Waiting for the AI service', paused: 'Paused', awaiting_approval: 'Ready — needs your approval', completed: 'Completed', needs_attention: 'Needs your attention', failed: 'Failed', cancelled: 'Cancelled' };
export const SUBTASK_TEXT = { pending: 'Pending', running: 'Running', produced: 'Produced — awaiting review', needs_correction: 'Needs correction', accepted: 'Accepted', failed: 'Failed (attempts exhausted)' };
export const VERIFICATION_TEXT = { independent_review_passed: 'Independent review PASSED for every subtask. Project tests were NOT run (BLOCKED: no approved sandbox).', self_reviewed_not_independent: 'NOT independently verified: the only available reviewer was an author. Project tests NOT run.', unreviewed: 'NOT reviewed (reviewer gave no usable verdict). Project tests NOT run.', partially_independent_review: 'Only partly independently reviewed. Project tests NOT run.' };
export const verificationText = v => (v ? VERIFICATION_TEXT[v.kind] || 'Unknown verification state.' : 'No verification yet.');
const SETTLED = new Set(['completed', 'failed', 'cancelled']);
/** Which controls are legal for this server state (the server re-validates every call). */
export function runButtons(run) {
  if (!run) return [];
  const s = run.state; const b = []; const add = (key, label, extra = {}) => b.push({ key, label, ...extra });
  if (s === 'created') add('plan', run.error?.code === 'plan_invalid' ? 'Plan again' : 'Generate plan');
  if (['planned', 'running'].includes(s)) { add('step', 'Run next step'); add('auto', 'Run all steps'); }
  if (s === 'waiting_external_service') add('resume', 'Resume (retry the AI service)');
  if (s === 'paused') add('resume', 'Resume');
  if (s === 'needs_attention' && run.error?.code !== 'budget_exhausted') add('resume', 'Resume');
  if (['planned', 'running', 'waiting_external_service'].includes(s)) add('pause', 'Pause');
  if (s === 'awaiting_approval') add('preview', 'Preview changes');
  if (!SETTLED.has(s)) add('cancel', 'Cancel run', { danger: true });
  return b;
}
export const isSettledForAuto = run => !run || !['planned', 'running'].includes(run.state);
/** Drives real server steps until the server says it is no longer runnable. `onUpdate(run)` receives each persisted state; `shouldStop()` lets the user interrupt between steps. Bounded. */
export async function stepUntilSettled(api, runId, { onUpdate = () => {}, shouldStop = () => false, maxSteps = 40 } = {}) {
  let last = null;
  for (let i = 0; i < maxSteps; i++) { if (shouldStop()) break; const r = await api.step(runId); last = r.run; onUpdate(last); if (r.idle || isSettledForAuto(last)) break; }
  return last;
}
export function usageSummary(run) {
  const u = run?.usage; if (!u) return null;
  return { calls: u.calls, maxCalls: run.limits?.maxModelCalls, tokens: u.tokens.total, maxTokens: run.limits?.maxTotalTokens, unreported: u.unreportedCalls, models: Object.entries(u.byModel || {}).map(([k, v]) => ({ model: k.replace('\u0000', ':'), calls: v.calls, tokens: v.tokens, avgLatencyMs: v.calls ? Math.round(v.totalLatencyMs / v.calls) : null, failures: v.failures })) };
}
export function subtaskRows(run) {
  return (run?.subtasks || []).map(s => { const last = s.attempts.at(-1); return { id: s.id, title: s.title, tier: s.tier, state: SUBTASK_TEXT[s.state] || s.state, raw: s.state, dependsOn: s.dependsOn.join(', ') || '—', model: last?.model ? `${last.provider || ''} · ${last.model}` : '—', attempts: s.attempts.length, checks: s.checks ? (s.checks.passed ? 'Deterministic checks PASSED' : `FAILED: ${s.checks.failed.join(', ')}`) : 'Not checked yet', review: s.review ? `${s.review.verdict}${s.review.independent ? ' (independent)' : ' (NOT independent)'}${s.review.coverage === 'partial' ? ' · partial coverage' : ''}` : 'Not reviewed yet', issues: s.issues || [] }; });
}
export const criteriaRows = run => (run?.criteria || []).map(c => ({ id: c.id, status: c.informational && c.status === 'FAIL' ? 'BLOCKED' : c.status, detail: c.detail }));
export const previewExpected = preview => (preview?.items || []).map(i => ({ path: i.path, newSha: i.newSha, baseSha: i.baseSha }));
export const preflightApply = (preview, run) => (!preview?.items?.length ? 'Nothing to apply.' : run?.state !== 'awaiting_approval' ? 'The run is not awaiting approval.' : null);
export const bellText = n => (n.unread ? `${n.unread} unread notification${n.unread === 1 ? '' : 's'}` : 'No unread notifications');
/** Browser notification only while the app is open; never claims background delivery. */
export function showBrowserNotifications(list, seen, NotificationImpl = globalThis.Notification) {
  if (!NotificationImpl || NotificationImpl.permission !== 'granted') return [];
  const fresh = (list || []).filter(n => !n.readAt && !seen.has(n.id)); for (const n of fresh) { seen.add(n.id); try { new NotificationImpl(n.title, { body: n.body, tag: n.id }); } catch { /* some mobile browsers require a service worker */ } } return fresh;
}
