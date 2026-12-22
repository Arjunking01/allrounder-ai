// Durable missions over the existing adapter contract (get/putIfAbsent/compareAndSet/list). Durability == the adapter's durability (see storage report).
import { newMission, applyTransition, canTransition, taskStateEffect, evaluateEvidence, TERMINAL, LEASE_MS } from '../../src/lib/agents/mission-machine.js';
import { redactDeep } from '../../src/lib/agents/guardian.js';
const e = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
export class MissionStore {
  constructor(taskStore) { this.ts = taskStore; this.a = taskStore.a; }
  storageReport() { const i = this.ts.info; return { adapter: i.adapter, durable: i.durable, scope: i.scope, note: i.scope === 'global' ? 'Shared store: missions are visible to every server instance.' : i.durable ? 'Durable on THIS host only; other server instances do not see these missions.' : 'NOT durable: missions are lost when this server process restarts. Export regularly.' }; }
  async create(owner, input, { now } = {}) {
    if (!owner) throw e('owner_required', 'Session required.', 401);
    if (input?.migratedFrom) { const g = await this.a.putIfAbsent(`mission-import:${owner}:${String(input.migratedFrom).slice(0, 80)}`, { at: Date.now() }); if (!g.ok) throw e('already_imported', 'This local mission was already imported.', 409); }
    const m = newMission(owner, redactDeep(input), { storage: this.storageReport(), now }); const r = await this.a.putIfAbsent(`mission:${m.id}`, { owner, mission: m });
    if (!r.ok) throw e('conflict', 'Mission id collision.', 409); return { ...m, _version: r.version };
  }
  async get(owner, id) { const r = await this.a.get(`mission:${id}`); if (!r || r.value.owner !== owner) return null; return { ...r.value.mission, _version: r.version }; }
  async list(owner, limit = 50) { return (await this.a.list('mission:', 500)).filter(r => r.value.owner === owner).map(r => r.value.mission).sort((x, y) => y.updatedAt - x.updatedAt).slice(0, limit); }
  async mutate(owner, id, fn, { retries = 6 } = {}) {
    for (let i = 0; i <= retries; i++) {
      const r = await this.a.get(`mission:${id}`); if (!r || r.value.owner !== owner) throw e('not_found', 'Mission not found.', 404);
      const next = await fn(structuredClone(r.value.mission)); const w = await this.a.compareAndSet(`mission:${id}`, r.version, { owner, mission: next });
      if (w.ok) return { ...next, _version: w.version };
    }
    throw e('conflict', 'Concurrent update conflict; retry.', 409);
  }
  /** Guarded transition. `completed` needs backend evidence: every linked CORE task completed with no failed verification (or an explicit, labelled user attestation when nothing is linked). */
  async transition(owner, id, to, opts = {}) {
    const now = opts.now ?? Date.now();
    return this.mutate(owner, id, async m => {
      if (m.state === 'waiting_for_external_service' && to === 'queued' && m.externalWait && !m.externalWait.resolvedAt) throw e('use_resume', 'Use the resume action: it checks that the service is available and reconciles uncertain work first.', 409);
      let verification = m.verification;
      if (to === 'completed') {
        if (m.linkedTasks.length) {
          const tasks = [];
          for (const lt of m.linkedTasks) { const t = await this.ts.getTask(owner, lt.taskId); if (!t) throw e('evidence_missing', `Linked task ${lt.taskId} not found.`, 409); if (t.state !== 'completed') throw e('evidence_missing', `Linked task ${lt.taskId} is "${t.state}", not completed.`, 409); tasks.push(t); }
          const ev = evaluateEvidence(tasks);
          if (ev.kind === 'blocked') throw e('verification_failed', `Verification failed or conflicted: ${ev.failed.map(f => `${f.agent}:${f.status}`).join(', ')}.`, 409);
          if (ev.kind === 'core_unverified' && opts.acknowledgeUnverified !== true) throw e('evidence_insufficient', `Not independently verified (${ev.unverified.map(u => `${u.agent}:${u.status}`).join(', ')}). Re-run verification, or complete with explicit acknowledgement that it is UNVERIFIED.`, 409);
          verification = { kind: ev.kind, at: now, tasks: tasks.map(t => t.id), ...(ev.unverified.length ? { unverified: ev.unverified.slice(0, 20) } : {}) };
        } else if (opts.attestation === true) verification = { kind: 'user_attested', at: now, note: 'No CORE task was executed; completion is the user\'s own statement.' };
        else throw e('evidence_missing', 'No linked CORE task. Link a completed task, or complete with an explicit user attestation.', 409);
      }
      const next = applyTransition(m, to, { ...opts, now }); next.verification = verification; return next;
    });
  }
  async linkTask(owner, id, taskId, { now = Date.now() } = {}) {
    const t = await this.ts.getTask(owner, String(taskId)); if (!t) throw e('task_not_found', 'CORE task not found for this session.', 404);
    return this.mutate(owner, id, m => { if (TERMINAL.has(m.state)) throw e('mission_terminal', 'Mission is finished.', 409); if (!m.linkedTasks.some(l => l.taskId === t.id)) m.linkedTasks.push({ taskId: t.id, at: now, request: String(t.request).slice(0, 120) }); m.updatedAt = now; return m; });
  }
  /** Idempotent step → CORE task binding: a step can be bound to exactly ONE task, so the same step cannot start duplicate work. */
  async bindStepTask(owner, id, stepId, taskId, { now = Date.now() } = {}) {
    const t = await this.ts.getTask(owner, String(taskId)); if (!t) throw e('task_not_found', 'CORE task not found for this session.', 404);
    return this.mutate(owner, id, m => {
      if (TERMINAL.has(m.state) || ['paused', 'draft'].includes(m.state)) throw e('mission_not_active', `Mission is "${m.state}"; steps cannot be bound now.`, 409);
      const st = m.steps.find(x => x.id === stepId); if (!st) throw e('step_not_found', 'Step not found.', 404);
      if (st.taskId && st.taskId !== t.id) throw e('step_already_bound', `Step already bound to ${st.taskId}; it cannot start a second task.`, 409);
      if (m.steps.some(x => x.id !== stepId && x.taskId === t.id)) throw e('task_already_bound', 'That CORE task already belongs to another step.', 409);
      st.taskId = t.id; st.status = 'bound'; m.currentStep = stepId; if (!m.linkedTasks.some(l => l.taskId === t.id)) m.linkedTasks.push({ taskId: t.id, at: now, stepId, request: String(t.request).slice(0, 120) }); m.updatedAt = now; return m;
    });
  }
  /** Artifact REFERENCE only (hash/size/version/summary): file contents are never stored in mission state. */
  async addArtifact(owner, id, kind, art, { now = Date.now() } = {}) {
    if (!['input', 'output'].includes(kind)) throw e('invalid_artifact_kind', 'kind must be input or output.');
    return this.mutate(owner, id, m => {
      if (TERMINAL.has(m.state)) throw e('mission_terminal', 'Mission is finished.', 409);
      const list = m.artifacts[kind === 'input' ? 'inputs' : 'outputs']; const name = String(art.name || 'file').split(/[\\/]/).pop().replace(/[^\w.\- ]/g, '_').slice(0, 120);
      if (list.length >= 50) throw e('too_many_artifacts', 'Artifact limit reached.', 409);
      const same = list.filter(a => a.name === name); const dup = same.find(a => a.sha256 === art.sha256); if (dup) { if (art.blobId && !dup.blobId) { dup.blobId = art.blobId; dup.stored = true; dup.status = art.status || dup.status; m.updatedAt = now; } return m; } // idempotent re-register of identical bytes
      list.push({ id: `art-${list.length + 1}`, name, sha256: String(art.sha256), size: Number(art.size) || 0, version: same.length + 1, status: art.status || 'registered', summary: art.summary || null, overview: art.overview || null, blobId: art.blobId || null, stored: !!art.blobId, role: art.role || null, verification: art.verification || null, createdAt: now });
      m.updatedAt = now; return m;
    });
  }
  /** Record an orchestration run on the mission (visibility + provenance). Upserts by runId; does NOT by itself satisfy completion evidence for the mission. */
  async linkRun(owner, id, run, { now = Date.now() } = {}) {
    return this.mutate(owner, id, m => { const list = m.linkedRuns || (m.linkedRuns = []); const rec = { runId: String(run.id).slice(0, 40), title: String(run.title || '').slice(0, 80), state: String(run.state), verification: run.verification?.kind || null, appliedBatch: run.applied?.complete ? run.applied.batchId : null, workspaceId: run.workspaceId || null, at: now }; const i = list.findIndex(x => x.runId === rec.runId); if (i >= 0) list[i] = { ...list[i], ...rec }; else list.push(rec); m.linkedRuns = list.slice(-20); m.updatedAt = now; return m; });
  }
  /** Quota exhaustion: ONE conditional write moves the mission to waiting_for_external_service, records the real classification + timestamp and appends a checkpoint (inputs/steps/evidence are untouched).
   *  Returns the persisted mission, or throws; callers must not claim a pause unless this resolved. Idempotent when already waiting. */
  async pauseForExternalService(owner, id, { failureClass, message = '', now = Date.now(), inFlightTaskIds = [] } = {}) {
    let already = false;
    const m = await this.mutate(owner, id, async cur => {
      if (cur.state === 'waiting_for_external_service') { already = true; return cur; }
      if (!canTransition(cur.state, 'waiting_for_external_service')) throw Object.assign(e('not_pausable', `Mission is "${cur.state}"; only a queued or running mission can wait for a service.`, 409), { state: cur.state });
      const next = applyTransition(cur, 'waiting_for_external_service', { actor: 'system', reason: `storage: ${failureClass}`, now });
      next.externalWait = { failureClass: String(failureClass).slice(0, 40), since: now, message: String(message).replace(/https?:\/\/\S+/g, '[url]').slice(0, 200), resumedFrom: cur.state, automaticRetry: false, inFlightTasks: inFlightTaskIds.map(x => String(x).slice(0, 80)).slice(0, 20) };
      next.checkpoints.push({ id: `cp-${next.checkpoints.length + 1}`, at: now, state: cur.state, currentStep: cur.currentStep, note: `Paused: ${failureClass}. Last safe state kept.` }); next.checkpoints = next.checkpoints.slice(-50);
      return next;
    });
    return { ...m, alreadyWaiting: already };
  }
  /** Leaving the external wait. Uncertain linked work is reconciled FIRST (same rules as recover): a task that may have run is never re-queued blindly. */
  async resumeFromExternalWait(owner, id, { now = Date.now() } = {}) {
    return this.mutate(owner, id, async m => {
      if (m.state !== 'waiting_for_external_service') return m; // duplicate resume: no second transition
      const inflight = new Set(m.externalWait?.inFlightTasks || []); const effects = []; for (const lt of m.linkedTasks) { const t = await this.ts.getTask(owner, lt.taskId); effects.push(!t ? 'ambiguous' : inflight.has(lt.taskId) && !['completed', 'failed', 'cancelled'].includes(t.state) ? 'ambiguous' : taskStateEffect(t.state)); } // a task that was IN FLIGHT when storage failed may have run a tool whose outcome was never stored: never re-queue it on the strength of a stale record
      const uncertain = effects.includes('ambiguous'); const to = uncertain ? 'needs_attention' : 'queued';
      const next = applyTransition(m, to, { actor: 'system', reason: uncertain ? 'service back; a linked task may have run before the pause - not repeated' : 'service available again', now, error: 'A linked CORE task has an unknown outcome after the storage pause. Review it; it was NOT re-run.' });
      next.externalWait = { ...m.externalWait, resolvedAt: now, resolvedTo: to }; return next;
    });
  }
  async addCheckpoint(owner, id, note, { now = Date.now() } = {}) { return this.mutate(owner, id, m => { m.checkpoints.push({ id: `cp-${m.checkpoints.length + 1}`, at: now, state: m.state, currentStep: m.currentStep, note: String(note || '').slice(0, 200) }); m.checkpoints = m.checkpoints.slice(-50); m.updatedAt = now; return m; }); }
  async heartbeat(owner, id, { now = Date.now() } = {}) { return this.mutate(owner, id, m => { if (m.state !== 'running') throw e('not_running', 'Only a running mission has a lease.', 409); m.lease = { ...m.lease, until: now + LEASE_MS }; m.updatedAt = now; return m; }); }
  /** Restart recovery. NEVER executes anything. Expired-lease running/verifying missions are reconciled against their linked CORE tasks. */
  async recover(owner, { now = Date.now() } = {}) {
    const report = []; const missions = await this.list(owner, 200);
    for (const m of missions) {
      if (!['running', 'verifying'].includes(m.state) || !(m.lease ? m.lease.until < now : m.state === 'running')) continue;
      const effects = []; for (const lt of m.linkedTasks) { const t = await this.ts.getTask(owner, lt.taskId); effects.push(t ? taskStateEffect(t.state) : 'ambiguous'); }
      let to, reason;
      if (effects.includes('ambiguous')) { to = 'needs_attention'; reason = 'Lease expired while a linked CORE task was running/unknown; it may have executed a side effect. Not repeated.'; }
      else if (effects.includes('failed')) { to = 'failed'; reason = 'A linked CORE task failed.'; }
      else if (effects.includes('needs_attention')) { to = 'needs_attention'; reason = 'A linked CORE task is blocked/cancelled/needs your input; it is NOT re-queued.'; }
      else if (effects.includes('awaiting_approval')) { to = 'awaiting_approval'; reason = 'A linked CORE task is waiting for your approval; nothing was run.'; }
      else if (effects.length && effects.every(x => x === 'verified_candidate')) { to = m.state === 'running' ? 'verifying' : null; reason = 'All linked tasks completed; ready for verification.'; }
      else { to = m.state === 'running' ? 'queued' : 'needs_attention'; reason = 'Lease expired before any side effect was recorded; safe to queue again.'; }
      if (!to || !canTransition(m.state, to)) { report.push({ id: m.id, from: m.state, to: m.state, reason: 'no change' }); continue; }
      try { await this.mutate(owner, m.id, mm => applyTransition(mm, to, { actor: 'recovery', reason, now, error: reason })); report.push({ id: m.id, from: m.state, to, reason }); } catch (err) { report.push({ id: m.id, from: m.state, error: err.code || 'error' }); }
    }
    return report;
  }
  async exportAll(owner) { return { exportedAt: new Date().toISOString(), storage: this.storageReport(), missions: await this.list(owner, 500) }; }
}
