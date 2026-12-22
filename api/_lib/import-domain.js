// Phase 4.2l — domain validation for privileged records restored from a backup bundle.
// A bundle checksum proves INTEGRITY, not AUTHENTICITY (anyone who edits a file can recompute it) and owner-only access does not make a file's contents trustworthy.
// So records that can carry privilege are checked against the SAME invariants the normal creation paths enforce. Narrow on purpose: nothing is rewritten or "sanitised";
// a record either satisfies the invariants (restored byte-for-byte), is excluded with a stated reason (shown in the preview), or makes the whole import fail closed.
//  grant:  (Level-2 pre-authorisation) must satisfy createGrant limits, and an ACTIVE grant is never restored (it would bypass the Level-3 confirm, revive a revoked grant, reset the sent-history / daily cap). Re-create it with explicit approval.
//  skill:  must satisfy validateSkillInput + the deterministic safety checks used before approval (no credentials, no policy tampering, not a protected/core id); cannot be a core_policy or replace one.
//  task:   a task record carrying a PENDING approval is never restored (4.2m): on restore the approval nonce's consumption marker is gone
//          (nonce: records are not exported), the original session context is gone, and GET /api/core-task re-signs pending approvals on read —
//          so restoring one would hand a fresh executable token for authority that was never re-approved through the normal workflow.
//          Such tasks are EXCLUDED (reported in the preview, part of the signed snapshot), never rewritten. History with only
//          consumed/expired/rejected approvals restores byte-for-byte. Task identity is strictly checked (owner, embedded id vs key, approval fields).
//  4.2m prefix audit (see docs/PHASE-4.2M-PREFIX-CLASSIFICATION.md for the full table). Restoration policy per prefix, derived from the REAL writers (not from assumptions):
//    mission:       identity + state (MISSION_STATES imported from mission-machine, the single source of truth) + lease shape. A mission holding an UNEXPIRED run lease is excluded; an
//                   expired-lease or idle mission restores and is reconciled by MissionStore.recover(), which NEVER executes and sends a mission with a missing linked task to needs_attention.
//    orun:          ONLY terminal runs (completed / failed / cancelled) restore, as inert history. Every non-terminal run is excluded: ChangeControl.applyRunEdits() accepts a run in
//                   'awaiting_approval' and RECORDS an "independent review" derived from the run record, so a restored (or crafted) unfinished run would inject a verification verdict
//                   that no reviewer ever produced. Identity (owner/mission/run id) must match the key.
//    idem:          real statuses are running|done|awaiting|cancelled|failed; taskId may be null (a claim is created before its task). A live 'running' claim is excluded (it would
//                   block the legitimate retry of an operation this process is not running). A claim that points at a task EXCLUDED from the same bundle is excluded too (it would
//                   permanently answer a same-key retry with a dangling "task record unavailable"). Other records only prevent duplicate submission, which is true history.
//    notif / notifdedupe: inert text records rendered as plain text (no HTML sink exists); validated for id consistency, a known event, bounded strings and a severity that matches the event.
//    mission-import: inert import marker {at}; it truthfully records that a local mission was already imported.
//  A checksum proves integrity, NOT authenticity: whoever can reseal a bundle can author any record. Restored mission/run COMPLETED or VERIFIED claims are therefore unauthenticated history —
//  nothing executable derives from them (live transitions re-validate linked-task evidence, and applyRunEdits only accepts a live awaiting_approval run).
// All excluded records are reported in the preview with a reason and are part of the signed snapshot; nothing is silently rewritten.
import { createHash } from 'node:crypto';
import { validateTemplate, PROTECTED_RULES } from './policy.js';
import { validateSkillInput, runValidation, LIMITS as SKILL_LIMITS } from './skills.js';
import { BUILTIN_SKILLS } from './builtin-skills.js';
import { MISSION_STATES } from '../../src/lib/agents/mission-machine.js';
import { EVENTS as NOTIF_EVENTS } from './notifications.js';
const sha = s => createHash('sha256').update(s).digest('hex');
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const num = v => typeof v === 'number' && Number.isFinite(v);
const GRANT_KEYS = new Set(['id', 'owner', 'templateSha256', 'template', 'recipientCategory', 'channel', 'maxPerDay', 'createdAt', 'expiresAt', 'revokedAt', 'sent']);
const GRANT_MAX_TTL_MS = 168 * 3600_000;
const SKILL_SAFETY_CHECKS = new Set(['no_credentials', 'no_policy_tampering', 'not_protected']);
const CORE_IDS = new Set(BUILTIN_SKILLS.filter(b => b.kind === 'core_policy').map(b => b.id));
export const APPROVAL_SLACK_MS = 60_000;

function grantProblems(value, id, owner) {
  const p = [];
  if (!isObj(value)) return ['grant_invalid'];
  if (Object.keys(value).some(k => !GRANT_KEYS.has(k))) p.push('grant_unknown_field');
  if (value.owner !== owner || value.id !== id || !/^grant-[a-f0-9]{12}$/.test(String(value.id))) p.push('grant_identity');
  try { validateTemplate(value.template); } catch { p.push('grant_template'); }
  if (typeof value.template !== 'string' || value.templateSha256 !== sha(value.template)) p.push('grant_template_hash');
  if (typeof value.recipientCategory !== 'string' || !/^[a-z0-9 _-]{3,60}$/.test(value.recipientCategory)) p.push('grant_category');
  if (!['instagram_dm', 'email'].includes(value.channel)) p.push('grant_channel');
  if (!Number.isInteger(value.maxPerDay) || value.maxPerDay < 1 || value.maxPerDay > 20) p.push('grant_cap');
  if (!num(value.createdAt) || !num(value.expiresAt) || value.expiresAt <= value.createdAt || value.expiresAt - value.createdAt > GRANT_MAX_TTL_MS) p.push('grant_lifetime');
  if (value.revokedAt !== null && !num(value.revokedAt)) p.push('grant_revoked_field');
  if (!Array.isArray(value.sent) || value.sent.length > 500 || value.sent.some(s => !isObj(s) || typeof s.rid !== 'string' || !/^[a-f0-9]{16}$/.test(s.rid) || !num(s.at) || typeof s.state !== 'string')) p.push('grant_sent_history');
  return p;
}
const bodyChecks = (cand) => runValidation(cand, [], []).checks.filter(c => SKILL_SAFETY_CHECKS.has(c.name) && c.status !== 'PASS');
function skillProblems(value, id) {
  const p = [];
  if (!isObj(value)) return ['skill_invalid'];
  if (value.id !== id) p.push('skill_identity');
  if (!['skill', 'knowledge'].includes(value.kind) || CORE_IDS.has(id) || PROTECTED_RULES.includes(id)) p.push('skill_protected'); // a backup can never carry or replace a core policy
  if (!['draft', 'validated', 'deprecated'].includes(value.status) || !Number.isInteger(value.version) || value.version < 1) p.push('skill_state');
  let cand = null; try { cand = validateSkillInput(value); } catch { p.push('skill_schema'); }
  if (cand && bodyChecks(cand).length) p.push('skill_unsafe_content');
  const vs = value.versions === undefined ? [] : value.versions; const ps = value.proposals === undefined ? [] : value.proposals;
  if (!Array.isArray(vs) || vs.length > SKILL_LIMITS.history + 1 || !Array.isArray(ps) || ps.length > SKILL_LIMITS.proposals * 4) p.push('skill_history_size');
  else {
    // archived versions can be re-activated by a rollback and proposals can be approved later: neither path re-checks content, so check it here.
    for (const v of vs) { if (!isObj(v) || typeof v.body !== 'string' || v.body.length > SKILL_LIMITS.body || bodyChecks({ id, title: String(v.title || ''), tags: [], body: v.body }).length) { p.push('skill_unsafe_history'); break; } }
    for (const x of ps) { const c = x?.candidate; if (!isObj(c) || typeof c.body !== 'string' || c.body.length > SKILL_LIMITS.body || bodyChecks({ id, title: String(c.title || ''), tags: [], body: c.body }).length) { p.push('skill_unsafe_proposal'); break; } }
  }
  return p;
}
// Real approval statuses: pending -> consumed | rejected | expired (approvals.js) | cancelled (core-action cancel() marks pending approvals cancelled).
const APPROVAL_STATES = new Set(['pending', 'consumed', 'expired', 'rejected', 'cancelled']);
function approvalShapeProblems(a, taskId) {
  if (!isObj(a)) return ['task_approval_invalid'];
  if (typeof a.id !== 'string' || !/^apr-[a-zA-Z0-9-]{8,64}$/.test(a.id)) return ['task_approval_invalid'];
  if (a.taskId !== taskId) return ['task_approval_invalid']; // an approval bound to a different task must not ride along
  if (typeof a.toolId !== 'string' || a.toolId.length < 2 || a.toolId.length > 80) return ['task_approval_invalid'];
  if (!APPROVAL_STATES.has(a.status)) return ['task_approval_invalid'];
  if (!num(a.expiresAt)) return ['task_approval_invalid'];
  if (typeof a.nonce !== 'string' || a.nonce.length < 16 || a.nonce.length > 200) return ['task_approval_invalid'];
  if (a.args !== undefined && !isObj(a.args)) return ['task_approval_invalid'];
  if (a.scope !== undefined && typeof a.scope !== 'string') return ['task_approval_invalid'];
  if (a.reason !== undefined && (typeof a.reason !== 'string' || a.reason.length > 400)) return ['task_approval_invalid'];
  return [];
}
/** Returns { problems, exclude }. A task with a pending approval is excluded (never restored, never rewritten); shape/identity violations reject the import. */
function taskProblems(value, id, owner) {
  const problems = [];
  if (!isObj(value) || value.owner !== owner) return { problems: ['task_invalid'], exclude: false };
  if (!isObj(value.task)) return { problems: ['task_invalid'], exclude: false }; // real shape: { owner, task: { id, state, approvals: [] } }
  if (value.task.id !== id) return { problems: ['task_identity'], exclude: false }; // embedded id must match the key
  const ap = value.task.approvals === undefined ? [] : value.task.approvals;
  if (!Array.isArray(ap)) return { problems: ['task_approval_invalid'], exclude: false };
  let hasPending = false; const seen = new Set();
  for (const a of ap) {
    const sp = approvalShapeProblems(a, id); if (sp.length) { problems.push(...sp); continue; }
    if (seen.has(a.id)) { problems.push('task_approval_invalid'); continue; } seen.add(a.id);
    if (a.status === 'pending') hasPending = true;
  }
  return { problems, exclude: hasPending };
}
const bad = p => ({ problems: p, exclude: false });
function missionProblems(value, id, owner, now) {
  if (!isObj(value) || value.owner !== owner || !isObj(value.mission)) return bad(['mission_invalid']);
  const m = value.mission;
  if (m.id !== id) return bad(['mission_identity']);
  if (m.owner !== undefined && m.owner !== owner) return bad(['mission_identity']);
  if (typeof m.state !== 'string' || !MISSION_STATES.includes(m.state)) return bad(['mission_state_invalid']);
  if (m.lease !== undefined && m.lease !== null && (!isObj(m.lease) || !num(m.lease.until))) return bad(['mission_lease_invalid']);
  return { problems: [], exclude: !!(m.lease && m.lease.until > now), reason: 'mission_active_lease_not_restored' };
}
// Orchestrator runs (orchestrator.js TERMINAL): only these restore. Everything else — created / planning / running / awaiting_approval / paused / waiting — is unfinished authority.
const ORUN_TERMINAL = new Set(['completed', 'failed', 'cancelled']);
function orunProblems(value, key, owner) {
  const segs = key.split(':'); // orun:<owner>:<mid>:<id>
  if (segs.length !== 4 || segs[1] !== owner) return bad(['orun_identity']);
  if (!isObj(value) || value.id !== segs[3] || value.missionId !== segs[2]) return bad(['orun_identity']);
  if (value.owner !== undefined && value.owner !== owner) return bad(['orun_identity']);
  if (typeof value.state !== 'string' || !value.state) return bad(['orun_state_invalid']);
  return { problems: [], exclude: !ORUN_TERMINAL.has(value.state), reason: 'orun_unfinished_run_not_restored' };
}
// Real idempotency statuses (core-task.js / core-action.js finish()): running | done | awaiting | cancelled | failed. taskId is null until a task exists.
const IDEM_STATES = new Set(['running', 'done', 'awaiting', 'cancelled', 'failed']);
function idemProblems(value, now) {
  if (!isObj(value) || !(value.taskId === null || typeof value.taskId === 'string') || !IDEM_STATES.has(value.status) || !Number.isInteger(value.attempts) || value.attempts < 1 || !num(value.leaseUntil)) return bad(['idem_invalid']);
  if (value.finishedAt !== undefined && !num(value.finishedAt)) return bad(['idem_invalid']);
  if (value.previousTaskId !== undefined && typeof value.previousTaskId !== 'string') return bad(['idem_invalid']);
  return { problems: [], exclude: value.status === 'running' && value.leaseUntil > now, reason: 'idem_running_claim_not_restored' };
}
function missionImportProblems(value) { return isObj(value) && num(value.at) ? [] : ['mission_import_invalid']; }
const NOTIF_SEVERITIES = new Set(['success', 'error', 'warning', 'info', 'action']);
const noCtl = s => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s);
function notifProblems(value, key, owner) {
  const segs = key.split(':'); // notif:<owner>:<id>
  if (segs.length !== 3 || segs[1] !== owner) return ['notif_identity'];
  if (!isObj(value) || value.id !== segs[2] || typeof value.event !== 'string' || !num(value.at)) return ['notif_invalid'];
  if (value.readAt !== undefined && value.readAt !== null && !num(value.readAt)) return ['notif_invalid'];
  if (!Object.hasOwn(NOTIF_EVENTS, value.event)) return ['notif_invalid']; // only real EVENTS keys
  for (const f of ['title', 'body', 'ref']) if (value[f] !== undefined && (typeof value[f] !== 'string' || value[f].length > 400 || !noCtl(value[f]))) return ['notif_invalid'];
  if (value.severity !== undefined) { if (!NOTIF_SEVERITIES.has(value.severity)) return ['notif_invalid']; const def = NOTIF_EVENTS[value.event]; if (def && def.severity !== value.severity) return ['notif_invalid']; } // a message cannot claim a different severity than its event
  return [];
}
function notifdedupeProblems(value) { return isObj(value) && num(value.at) ? [] : ['notifdedupe_invalid']; }
/** Classify every record of an (integrity-checked, ownership-checked) bundle. Returns { problems: string[], excluded: [{key, reason}] }. Deterministic for a given (records, owner, now). */
export function classifyRecords(records, owner, now) {
  const problems = []; const excluded = []; const excludedTasks = new Set(); const idemRecs = [];
  for (const r of records) {
    if (r.key.startsWith(`grant:${owner}:`)) {
      const id = r.key.slice(`grant:${owner}:`.length); const gp = grantProblems(r.value, id, owner); if (gp.length) { problems.push(...gp); continue; }
      if (r.value.revokedAt === null && r.value.expiresAt > now) excluded.push({ key: r.key, reason: 'active_grant_not_restored' });
    } else if (r.key.startsWith(`skill:${owner}:`)) problems.push(...skillProblems(r.value, r.key.slice(`skill:${owner}:`.length)));
    else if (r.key.startsWith('task:')) {
      const tp = taskProblems(r.value, r.key.slice('task:'.length), owner);
      problems.push(...tp.problems);
      if (tp.exclude && !tp.problems.length) { excluded.push({ key: r.key, reason: 'task_pending_approval_not_restored' }); excludedTasks.add(r.key.slice('task:'.length)); }
    }
    else if (r.key.startsWith('mission:')) {
      const mp = missionProblems(r.value, r.key.slice('mission:'.length), owner, now);
      problems.push(...mp.problems);
      if (mp.exclude && !mp.problems.length) excluded.push({ key: r.key, reason: mp.reason });
    }
    else if (r.key.startsWith(`orun:${owner}:`)) {
      const op = orunProblems(r.value, r.key, owner);
      problems.push(...op.problems);
      if (op.exclude && !op.problems.length) excluded.push({ key: r.key, reason: op.reason });
    }
    else if (r.key.startsWith(`idem:${owner}:`)) {
      const ip = idemProblems(r.value, now);
      problems.push(...ip.problems);
      if (ip.exclude && !ip.problems.length) excluded.push({ key: r.key, reason: ip.reason }); else if (!ip.problems.length) idemRecs.push(r);
    }
    else if (r.key.startsWith(`mission-import:${owner}:`)) problems.push(...missionImportProblems(r.value));
    else if (r.key.startsWith(`notif:${owner}:`)) problems.push(...notifProblems(r.value, r.key, owner));
    else if (r.key.startsWith(`notifdedupe:${owner}:`)) problems.push(...notifdedupeProblems(r.value));
  }
  // Second pass (cross-record): an idempotency record that points at a task excluded from THIS bundle would answer a same-key retry with a dangling reference forever.
  for (const r of idemRecs) if (r.value.taskId && excludedTasks.has(r.value.taskId)) excluded.push({ key: r.key, reason: 'idem_task_not_restored' });
  return { problems: [...new Set(problems)], excluded };
}
