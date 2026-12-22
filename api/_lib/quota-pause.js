// Quota-aware mission pausing (Phase 4.2c). Truth rules:
//  * A mission is only ever reported as "waiting_for_external_service / checkpoint preserved" if THAT state transition was persisted (CAS write succeeded). Otherwise the result says `persisted:false` and nothing is claimed.
//  * Only a classified storage_quota_exhausted pauses. Ordinary rate limits / timeouts get bounded retries for idempotent reads (done in the adapter) and never move a mission.
//  * Pausing never retries in a loop: exactly one persist attempt, then a truthful report. No external step is ever replayed.
//  * Because the SAME database may be what is blocked, the persist attempt can itself fail. That is reported, kept in a clearly-labelled process-local ledger (lost on restart), and reconciled by resume/recover.
import { NotificationStore } from './notifications.js';
export const PAUSE_CLASSES = ['storage_quota_exhausted'];
export const TRANSIENT_CLASSES = ['storage_rate_limited', 'storage_timeout', 'storage_unavailable'];
export const isQuotaFailure = e => Boolean(e) && PAUSE_CLASSES.includes(e.code);
export const isTransientFailure = e => Boolean(e) && TRANSIENT_CLASSES.includes(e.code);
// process-local evidence (NOT durable; says so in the UI)
const ledger = new Map(); // `${owner}|${missionId}` -> { persisted, at, failureClass, notified }
export const pauseLedger = { record: (o, id, v) => { ledger.set(`${o}|${id}`, { at: Date.now(), ...v }); if (ledger.size > 500) ledger.delete(ledger.keys().next().value); }, get: (o, m) => ledger.get(`${o}|${m}`) || null, clear: () => ledger.clear(), summary: o => { let persisted = 0, unpersisted = 0; for (const [k, v] of ledger) if (k.startsWith(`${o}|`)) v.persisted ? persisted++ : unpersisted++; return { persisted, unpersisted, scope: 'this-server-process' }; } };
/** Pause ONE mission because storage reported a confirmed quota exhaustion. Idempotent: an already-waiting mission is not written again. */
export async function pauseMissionForQuota({ ms, adapter, owner, missionId, failure, now = Date.now(), notify = true, inFlightTaskIds = [] }) {
  const k = `${owner}|${missionId}`; const out = { missionId, failureClass: failure.code, persisted: false, notified: false, state: null, note: '' };
  try {
    const m = await ms.pauseForExternalService(owner, missionId, { failureClass: failure.code, message: failure.message, now, inFlightTaskIds });
    out.persisted = true; out.state = m.state; out.alreadyWaiting = m.alreadyWaiting === true; out.note = 'Mission state saved as waiting_for_external_service; inputs, completed steps and the last checkpoint are preserved. No automatic retry will run.';
    ledger.set(k, { persisted: true, at: now, failureClass: failure.code });
    if (notify && !m.alreadyWaiting) { try { const r = await new NotificationStore(adapter).emit(owner, { event: 'waiting_external', missionId, ref: `quota:${m.externalWait.since}`, title: m.title, detail: 'Storage free-plan quota is exhausted. Your progress was saved; resume after the quota resets or the owner changes the storage plan.' }); out.notified = !r.duplicate; } catch { out.notified = false; out.notifyError = 'notification_not_persisted'; } }
  } catch (e) {
    ledger.set(k, { persisted: false, at: now, failureClass: failure.code });
    out.note = e.code === 'not_pausable' ? `Mission is "${e.state}" and is not executing; nothing to pause.` : 'The pause could NOT be saved (storage is unavailable or the mission cannot move to that state). The mission record is unchanged; nothing is claimed as paused.';
    out.persistError = e.code || 'error';
  }
  return out;
}
/** Resume gate: service must answer a live health probe, uncertain work is reconciled FIRST, and a second resume is a no-op. */
export async function resumeFromQuota({ ms, adapter, owner, missionId, now = Date.now() }) {
  const guard = adapter.guard || null; const control = fn => (guard ? guard.runControl(fn) : fn());
  const m0 = await control(() => ms.get(owner, missionId)); if (!m0) throw Object.assign(new Error('Mission not found.'), { code: 'not_found', status: 404 }); // ownership: get() returns null for another owner's mission
  if (m0.state !== 'waiting_for_external_service') return { resumed: false, alreadyResumed: true, mission: m0, note: `Mission is "${m0.state}", not waiting for a service.` };
  const h = await control(async () => (typeof adapter.health === 'function' ? adapter.health() : { reachable: true })); // live probe FIRST; a reachable probe also clears the local halt
  if (!h.reachable) throw Object.assign(new Error(h.failureClass === 'storage_quota_exhausted' ? 'Storage quota is still exhausted. Nothing was resumed.' : 'Storage is still unreachable. Nothing was resumed.'), { code: 'service_still_unavailable', status: 409, failureClass: h.failureClass || null });
  if (guard?.halted) guard.clear();
  const m = await ms.resumeFromExternalWait(owner, missionId, { now }); ledger.delete(`${owner}|${missionId}`);
  // Uncertain writes seen by this process for this mission's tasks were reconciled by re-reading the stored task state inside resumeFromExternalWait; forget them now.
  const ids = new Set([`mission:${missionId}`, ...(m.linkedTasks || []).map(l => `task:${l.taskId}`)]);
  const reconciledUncertain = guard ? guard.settleUncertain(k => ids.has(k)) : 0;
  return { resumed: m.state === 'queued', mission: m, reconciledUncertainWrites: reconciledUncertain, note: m.state === 'queued' ? 'Service answered. Mission re-queued; completed steps and evidence were kept and steps with a recorded task are not re-run.' : 'Service answered, but a linked task has an uncertain outcome; the mission needs your attention instead of being re-run.' };
}
