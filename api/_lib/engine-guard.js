// Phase 4.2d — one place that turns a classified storage failure inside ANY execution path into a truthful, safe response.
// Used by /api/core-task, /api/core-action and /api/missions. It never retries, never claims a pause that was not persisted,
// and never marks a task that may have run a tool as "safe to re-run".
import { MissionStore } from './mission-store.js';
import { pauseMissionForQuota, isQuotaFailure, pauseLedger } from './quota-pause.js';

const ACTIVE = new Set(['queued', 'running', 'verifying']);
export const MAX_PAUSE_BATCH = 20; // deliberate bound on writes per failure
const LOOKUP_LIMIT = 200; // ms.list cap; reaching it means the lookup may have missed older active missions
export const quotaBody = (e, pause, extra = {}) => ({
  error: 'Storage free-plan quota is exhausted. Work that depends on saved state was stopped.', code: 'storage_quota_exhausted', retry: false, locallyHalted: e?.locallyHalted === true, pause,
  note: pause?.persisted ? 'The waiting state was saved; your last checkpoint is kept.' : 'The waiting state could NOT be saved because storage is unavailable. The last successfully stored checkpoint is unchanged; this server has stopped starting new work. Nothing is claimed as paused until storage answers again.', ...extra
});

/**
 * @param {object} p  { store, owner, e, taskId?, missionId?, toolMayHaveRun? }
 * @returns {null | {status:number, body:object}}  null when `e` is not a confirmed quota failure (caller keeps its own policy).
 */
export async function handleEngineStorageFailure({ store, owner, e, taskId = null, missionId = null, toolMayHaveRun = false, uncertainNote = null, underlyingCode = null }) {
  if (!isQuotaFailure(e)) return null;
  const guard = store.a.guard || null; const extra = toolMayHaveRun ? { uncertainSideEffect: true, uncertainNote: uncertainNote || 'A tool may already have run for this task before storage failed. It will not be re-run; resume reconciles it first.', ...(underlyingCode ? { underlyingCode } : {}) } : {};
  if (!owner) return { status: 503, body: quotaBody(e, { attempted: false, persisted: false }, extra) };
  const run = fn => (guard ? guard.runControl(fn) : fn());
  const ms = new MissionStore(store); const adapter = store.a; const results = [];
  const lookupKey = `lookup|${owner}|${taskId || missionId || '*'}`;
  if (guard && !guard.allowAttempt(lookupKey)) {
    const cached = [...(missionId ? [missionId] : [])].map(id => ({ missionId: id, ...(pauseLedger.get(owner, id) || {}) }));
    return { status: 503, body: quotaBody(e, { attempted: false, throttled: true, persisted: cached.length ? cached.every(c => c.persisted) : false, missions: cached }, extra) };
  }
  let ids = missionId ? [missionId] : []; let lookupMayBeIncomplete = false;
  if (!ids.length && taskId) {
    try { ids = await run(async () => { const rows = await ms.list(owner, LOOKUP_LIMIT); lookupMayBeIncomplete = rows.length >= LOOKUP_LIMIT; return rows.filter(m => ACTIVE.has(m.state) && m.linkedTasks?.some(l => l.taskId === taskId)).map(m => m.id); }); }
    catch { pauseLedger.record(owner, `task:${taskId}`, { persisted: false, failureClass: e.code, reason: 'mission_lookup_failed' }); return { status: 503, body: quotaBody(e, { attempted: true, persisted: false, reason: 'mission_lookup_failed' }, extra) }; } // evidence stays process-local and is labelled so
  }
  ids = [...new Set(ids)]; // duplicates must never be counted or written twice
  // Bounded work: at most MAX_PAUSE_BATCH missions are written per failure (storage is already failing; every extra write is load on a blocked service).
  // The remainder is NEVER silently dropped: it is counted and listed, and `persisted` is only true when EVERY linked mission was saved.
  const batch = ids.slice(0, MAX_PAUSE_BATCH); const omitted = ids.slice(MAX_PAUSE_BATCH);
  for (const id of batch) {
    const r = await run(() => pauseMissionForQuota({ ms, adapter, owner, missionId: id, failure: e, inFlightTaskIds: taskId ? [taskId] : [] }));
    results.push({ missionId: id, persisted: r.persisted, notified: r.notified, state: r.state, alreadyWaiting: r.alreadyWaiting === true, persistError: r.persistError || null });
  }
  const truncated = omitted.length > 0;
  return { status: 503, body: quotaBody(e, {
    attempted: ids.length > 0,
    persisted: ids.length > 0 && !truncated && results.every(r => r.persisted), // all linked missions saved; false whenever any were omitted
    totalLinked: ids.length, processed: results.length, omitted: omitted.length, truncated, ...(truncated ? { omittedMissionIds: omitted, truncationNote: `Only ${MAX_PAUSE_BATCH} of ${ids.length} linked missions were processed in this attempt; the others were NOT saved as paused and are not claimed as paused.` } : {}),
    ...(lookupMayBeIncomplete ? { lookupMayBeIncomplete: true } : {}),
    missions: results, ...(ids.length ? {} : { reason: 'no_active_mission_linked' })
  }, extra) };
}

/** Phase 4.2f: a quota failure can be wrapped by a domain error that carries it as `cause` (e.g. ChangeControl's edit_outcome_uncertain: files written, record not finalised).
 *  Returns the confirmed-quota error found on `e` or its cause chain (max depth 3), else null. Only the confirmed quota class is ever returned. */
export function quotaCauseOf(e) { let x = e; for (let i = 0; i < 3 && x; i++, x = x.cause) if (isQuotaFailure(x)) return x; return null; }
/** Domain codes that mean "bytes may already be written to the working copy" even though the request failed. */
export const EDIT_UNCERTAIN_CODES = new Set(['edit_outcome_uncertain', 'batch_uncertain']);
export const EDIT_UNCERTAIN_NOTE = 'The edit batch may already be written to the working copy. It will not be repeated automatically; do not retry blindly — after storage recovers, reconcile the batch (verify or revert).';
