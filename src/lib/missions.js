const EVENT_LIMIT = 100;

export function appendMissionEvent(mission, type, details = {}, now = Date.now()) {
  const event = {
    id: `${mission.id}-event-${now}-${(mission.events?.length || 0) + 1}`,
    type: String(type).slice(0, 40),
    details: Object.fromEntries(Object.entries(details || {}).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value)).map(([key, value]) => [String(key).slice(0, 40), typeof value === 'string' ? value.slice(0, 240) : value]).slice(0, 8)),
    createdAt: now
  };
  return { ...mission, events: [...(Array.isArray(mission.events) ? mission.events : []), event].slice(-EVENT_LIMIT) };
}

export function createMission({ title, objective = '', steps = [], workspace = 'general', now = Date.now(), id = globalThis.crypto?.randomUUID?.() || `mission-${now}` }) {
  const cleanTitle = String(title || '').trim().slice(0, 100);
  const cleanSteps = (Array.isArray(steps) ? steps : [])
    .map(step => String(step || '').trim().slice(0, 240))
    .filter(Boolean)
    .slice(0, 30)
    .map((text, index) => ({ id: `${id}-step-${index + 1}`, text, done: false }));
  if (!cleanTitle) throw new Error('A mission needs a title.');
  if (!cleanSteps.length) throw new Error('Add at least one actionable step.');
  const mission = {
    id,
    title: cleanTitle,
    objective: String(objective || '').trim().slice(0, 1000),
    workspace,
    status: 'active',
    steps: cleanSteps,
    events: [],
    createdAt: now,
    updatedAt: now,
    completedAt: null
  };
  return appendMissionEvent(mission, 'mission_created', { title: cleanTitle, stepCount: cleanSteps.length }, now);
}

export function missionProgress(mission) {
  const steps = Array.isArray(mission?.steps) ? mission.steps : [];
  const done = steps.filter(step => step.done).length;
  return { done, total: steps.length, percent: steps.length ? Math.round((done / steps.length) * 100) : 0 };
}

export function toggleMissionStep(mission, stepId, now = Date.now()) {
  const target = (mission?.steps || []).find(step => step.id === stepId);
  if (!target) return mission;
  const steps = mission.steps.map(step => step.id === stepId ? { ...step, done: !step.done } : step);
  const progress = missionProgress({ steps });
  const completed = progress.total > 0 && progress.done === progress.total;
  const updated = {
    ...mission,
    steps,
    status: completed ? 'completed' : mission.status === 'completed' ? 'active' : mission.status,
    completedAt: completed ? (mission.completedAt || now) : null,
    updatedAt: now
  };
  const eventType = target.done ? 'step_reopened' : 'step_completed';
  const withStep = appendMissionEvent(updated, eventType, { stepId, stepText: target.text, progress: `${progress.done}/${progress.total}` }, now);
  return completed ? appendMissionEvent(withStep, 'mission_completed', { progress: '100%' }, now) : withStep;
}

export function setMissionPaused(mission, paused, now = Date.now()) {
  if (!mission || mission.status === 'completed' || (mission.status === 'paused') === paused) return mission;
  const updated = { ...mission, status: paused ? 'paused' : 'active', updatedAt: now };
  return appendMissionEvent(updated, paused ? 'mission_paused' : 'mission_resumed', {}, now);
}

export function sortMissions(missions) {
  const rank = { active: 0, paused: 1, completed: 2 };
  return [...(Array.isArray(missions) ? missions : [])].sort((a, b) =>
    (rank[a.status] ?? 3) - (rank[b.status] ?? 3) || (b.updatedAt || 0) - (a.updatedAt || 0)
  );
}

// ---- Phase 3.9: honest step capability states. Tracking is NOT execution; nothing here runs a tool. ----
export const CAPABILITY_LABELS = {
  manual: 'Manual step — you do this and tick it yourself',
  available_tool: 'A local CORE tool can help (needs your approval to run)',
  approval_required: 'Real tool exists but needs configuration and explicit approval',
  integration_missing: 'BLOCKED — no integration exists for this in this build',
  blocked: 'Blocked', planned: 'Planned', running: 'Running', completed_unverified: 'Marked done by you — not verified', verified: 'Verified with evidence', failed: 'Failed', cancelled: 'Cancelled'
};
const RULES = [
  [/\b(send|message|text|dm|whatsapp|telegram|sms|email)\b.*\b(to|members?|leads?|users?|contacts?)\b|\bsend (a )?messages?\b/i, 'integration_missing', 'message.send is unavailable: no messaging integration is connected.'],
  [/\b(open|launch|tap|click|control)\b.*\b(app|grok|android|phone|tablet)\b|\bgrok\b|\bautomation history\b|\bandroid\b/i, 'integration_missing', 'android.app_control is unavailable: no verified, permission-based Android integration exists.'],
  [/\b(google )?(sheets?|spreadsheet)\b/i, 'approval_required', 'Google Sheets tools need server credentials and per-operation approval; status is NOT TESTED until configured.'],
  [/\b(analy[sz]e|bullet|summari[sz]e notes|validate json|inspect csv|word count)\b/i, 'available_tool', 'Local deterministic tools can do this on text you provide; you approve each step.']
];
/** Derived (never persisted over user data): which capability state applies to a step's text. */
export function stepCapability(step) {
  if (step?.capability) return { capability: step.capability, reason: step.capabilityReason || '' };
  const text = String(step?.text || '');
  for (const [rx, capability, reason] of RULES) if (rx.test(text)) return { capability, reason };
  return { capability: 'manual', reason: 'No CORE tool matches this step.' };
}
/** Honest effective status: a ticked box is only "completed_unverified" unless evidence was attached. */
export function stepStatus(step) {
  if (step?.evidence?.verified === true) return 'verified';
  if (step?.done) return 'completed_unverified';
  const { capability } = stepCapability(step);
  return capability === 'integration_missing' ? 'integration_missing' : capability;
}
/** Attach CORE task evidence. Only evidence flagged verified by CORE verification marks a step verified. */
export function attachStepEvidence(mission, stepId, evidence, now = Date.now()) {
  if (!(mission?.steps || []).some(s => s.id === stepId)) return mission;
  const ev = { taskId: String(evidence?.taskId || '').slice(0, 80), verified: evidence?.verified === true, summary: String(evidence?.summary || '').slice(0, 300), at: now };
  const steps = mission.steps.map(s => s.id === stepId ? { ...s, evidence: ev } : s);
  return appendMissionEvent({ ...mission, steps, updatedAt: now }, ev.verified ? 'step_verified' : 'step_evidence_unverified', { stepId, taskId: ev.taskId }, now);
}
/** Mission-level honest report. */
export function missionReport(mission) {
  const steps = Array.isArray(mission?.steps) ? mission.steps : []; const by = {};
  for (const s of steps) { const k = stepStatus(s); by[k] = (by[k] || 0) + 1; }
  const blocked = steps.filter(s => !s.done && stepCapability(s).capability === 'integration_missing').length;
  return { counts: by, blockedSteps: blocked, verified: by.verified || 0, total: steps.length, persistence: 'device-local (browser storage); not cloud-persistent', executedByCore: false };
}
/** Backup/export of local mission data (read-only; does not alter storage). */
export function exportMissionsJson(missions) { return JSON.stringify({ exportedAt: new Date().toISOString(), persistence: 'device-local', missions: (missions || []).map(m => ({ ...m, report: missionReport(m) })) }, null, 2); }
