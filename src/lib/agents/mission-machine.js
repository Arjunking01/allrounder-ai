// Mission lifecycle (pure, no I/O). A MISSION is the user-facing unit; it links to one or more independent CORE TASKS (task-store `task:<id>`).
// Mission states are intentionally NOT identical to task states (core-runner STATES). Mapping is explicit in `taskStateEffect`.
export const MISSION_STATES = ['draft', 'planned', 'awaiting_approval', 'queued', 'running', 'verifying', 'completed', 'paused', 'waiting_for_external_service', 'failed', 'cancelled', 'needs_attention'];
export const TERMINAL = new Set(['completed', 'cancelled']);
export const MAX_RETRIES = 3;
export const LEASE_MS = 90_000;
export const TRANSITIONS = {
  draft: ['planned', 'cancelled'],
  planned: ['draft', 'awaiting_approval', 'queued', 'cancelled'],
  awaiting_approval: ['planned', 'queued', 'needs_attention', 'cancelled'],
  queued: ['running', 'paused', 'waiting_for_external_service', 'cancelled'],
  running: ['verifying', 'awaiting_approval', 'paused', 'waiting_for_external_service', 'failed', 'needs_attention', 'queued', 'cancelled'],
  verifying: ['completed', 'running', 'failed', 'needs_attention', 'waiting_for_external_service', 'cancelled'],
  paused: ['queued', 'cancelled'],
  waiting_for_external_service: ['queued', 'failed', 'needs_attention', 'cancelled'],
  needs_attention: ['planned', 'queued', 'failed', 'cancelled'],
  failed: ['planned', 'queued', 'cancelled'],   // failed → queued is a bounded retry (MAX_RETRIES)
  completed: [], cancelled: []
};
export const canTransition = (from, to) => (TRANSITIONS[from] || []).includes(to);
/** Explicit mapping: what a linked CORE task state implies for the mission (advice used by recovery; it never auto-completes). */
export function taskStateEffect(taskState) {
  return ({ completed: 'verified_candidate', failed: 'failed', cancelled: 'needs_attention', blocked: 'needs_attention', requires_user_input: 'needs_attention', awaiting_approval: 'awaiting_approval', running: 'ambiguous', verifying: 'ambiguous', created: 'safe_to_queue', planned: 'safe_to_queue' })[taskState] || 'ambiguous';
}
const id = p => `${p}-${globalThis.crypto.randomUUID()}`;
const cap = (s, n) => String(s ?? '').slice(0, n);
export function newMission(owner, input = {}, { storage = null, now = Date.now() } = {}) {
  const steps = (Array.isArray(input.steps) ? input.steps : []).slice(0, 50).map((s, i) => ({ id: cap(s?.id || `s${i + 1}`, 40), text: cap(typeof s === 'string' ? s : s?.text, 300), deps: (s?.deps || []).slice(0, 10).map(d => cap(d, 40)), status: 'pending', capability: s?.capability || null }));
  return { id: id('mission'), owner, title: cap(input.title, 120) || 'Untitled mission', objective: cap(input.objective, 1000), workspace: cap(input.workspace, 80) || null, state: 'draft', plan: Array.isArray(input.plan) ? input.plan.slice(0, 50).map(p => cap(p, 300)) : [], steps, currentStep: null,
    linkedTasks: [], approvals: [], routing: [], retryCount: 0, checkpoints: [], artifacts: { inputs: [], outputs: [] }, evidence: [], error: null, lastSuccessfulOperation: null, lease: null, verification: null,
    migratedFrom: input.migratedFrom ? cap(input.migratedFrom, 80) : null, storage, history: [{ at: now, from: null, to: 'draft', actor: 'user', reason: 'created' }], createdAt: now, updatedAt: now };
}
/** Pure transition. Throws {code} for illegal moves; guards are applied by the store (it can read linked tasks). */
export function applyTransition(m, to, { actor = 'user', reason = '', now = Date.now(), error = null, leaseHolder = null } = {}) {
  if (!MISSION_STATES.includes(to)) throw Object.assign(new Error(`Unknown state "${to}".`), { code: 'unknown_state', status: 400 });
  if (!canTransition(m.state, to)) throw Object.assign(new Error(`Illegal transition ${m.state} → ${to}.`), { code: 'illegal_transition', status: 409 });
  const next = structuredClone(m); next.history.push({ at: now, from: m.state, to, actor: cap(actor, 20), reason: cap(reason, 200) }); if (next.history.length > 200) next.history = next.history.slice(-200);
  if (m.state === 'failed' && to === 'queued') { if (m.retryCount >= MAX_RETRIES) throw Object.assign(new Error(`Retry limit (${MAX_RETRIES}) reached; resolve manually.`), { code: 'retry_limit', status: 409 }); next.retryCount = m.retryCount + 1; next.error = null; }
  if (to === 'running') next.lease = { holder: cap(leaseHolder || 'executor', 40), until: now + LEASE_MS }; else next.lease = null;
  if (to === 'failed' || to === 'needs_attention') next.error = cap(error || reason || to, 300);
  if (to === 'completed') next.lastSuccessfulOperation = { at: now, what: 'mission_completed' };
  next.state = to; next.updatedAt = now; return next;
}

/** Evidence contract (audited against core.js verifyResults): statuses PASS | FAIL | CONFLICT | NOT TESTED | IMPLEMENTED, NOT VERIFIED.
 *  FAIL/CONFLICT block. Empty verification or any NOT TESTED / IMPLEMENTED, NOT VERIFIED (e.g. proposal-only coding) = UNVERIFIED: allowed only with an explicit acknowledgement and never labelled core_verified. */
export function evaluateEvidence(tasks) {
  const failed = [], unverified = [];
  for (const t of tasks) {
    const v = Array.isArray(t.verification) ? t.verification : [];
    if (!v.length) { unverified.push({ taskId: t.id, agent: '-', status: 'NO_VERIFICATION' }); continue; }
    for (const x of v) { const st = String(x.status || '').toUpperCase(); if (st.startsWith('FAIL') || st.startsWith('CONFLICT')) failed.push({ taskId: t.id, agent: x.agent, status: x.status }); else if (st !== 'PASS') unverified.push({ taskId: t.id, agent: x.agent, status: x.status }); }
  }
  return { failed, unverified, kind: failed.length ? 'blocked' : unverified.length ? 'core_unverified' : 'core_verified' };
}
