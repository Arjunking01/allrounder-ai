// Browser-side client + view-model for backend missions. No React here so it is unit-testable.
import { TRANSITIONS, TERMINAL } from './agents/mission-machine.js';
const J = { 'content-type': 'application/json' };
async function call(fetchImpl, url, init) { const r = await fetchImpl(url, { credentials: 'same-origin', ...init }); let d = null; try { d = await r.json(); } catch { /* non-JSON */ } if (!r.ok) throw Object.assign(new Error(d?.error || (d?.result?.problems?.length ? `Import refused: ${d.result.problems.join(', ')}` : `Request failed (${r.status})`)), { code: d?.code || d?.result?.problems?.[0], status: r.status }); return d; }
export const missionApi = (fetchImpl = globalThis.fetch) => ({
  list: () => call(fetchImpl, '/api/missions'), exportAll: () => call(fetchImpl, '/api/missions?export=1'),
  storageStatus: () => call(fetchImpl, '/api/missions?storage=1'), storageJournals: () => call(fetchImpl, '/api/missions?storage_journals=1'), storageExport: () => call(fetchImpl, '/api/missions?storage_export=1'),
  storageAct: (body) => call(fetchImpl, '/api/missions', { method: 'POST', headers: J, body: JSON.stringify(body) }),
  act: (body) => call(fetchImpl, '/api/missions', { method: 'POST', headers: J, body: JSON.stringify(body) }),
  importLocal: (missions) => call(fetchImpl, '/api/missions', { method: 'POST', headers: J, body: JSON.stringify({ action: 'import_local', missions: missions.map(m => ({ id: m.id, title: m.title, outcome: m.outcome, steps: (m.steps || []).map(s => ({ text: s.text })) })) }) })
});
const LABEL = { queued: 'Queue', running: 'Start', paused: 'Pause', cancelled: 'Cancel', planned: 'Mark planned', verifying: 'Send to verification', completed: 'Complete', waiting_for_external_service: 'Wait for service', failed: 'Mark failed', needs_attention: 'Needs attention', draft: 'Back to draft', awaiting_approval: 'Request approval' };
const OFFER = new Set(['planned', 'queued', 'running', 'paused', 'verifying', 'completed', 'cancelled']); // buttons shown; rarer targets stay API-only
/** Buttons the UI may offer = legal transitions only (the server re-validates every one). */
export function missionButtons(m) { if (!m || TERMINAL.has(m.state)) return []; return (TRANSITIONS[m.state] || []).filter(t => OFFER.has(t)).map(to => ({ to, action: m.state === 'waiting_for_external_service' && to === 'queued' ? 'resume_external' : 'transition', label: (m.state === 'paused' || m.state === 'waiting_for_external_service') && to === 'queued' ? 'Resume' : LABEL[to] || to, needsEvidence: to === 'completed', danger: to === 'cancelled' })); }
export function missionSummary(m) {
  const ev = m.verification?.kind === 'core_verified' ? 'Verified by CORE evidence' : m.verification?.kind === 'core_unverified' ? 'Completed but NOT independently verified (acknowledged)' : m.verification?.kind === 'user_attested' ? 'Completed by your own statement (not verified)' : m.state === 'completed' ? 'Completed (no evidence recorded)' : 'Not verified';
  return { state: m.state.replaceAll('_', ' '), tasks: m.linkedTasks.length, retries: m.retryCount, evidence: ev, needsYou: ['needs_attention', 'awaiting_approval', 'failed'].includes(m.state), waiting: m.state === 'waiting_for_external_service', waitingNote: m.state === 'waiting_for_external_service' && m.externalWait ? `Waiting for an external service (${m.externalWait.failureClass === 'storage_quota_exhausted' ? 'storage free-plan quota exhausted' : String(m.externalWait.failureClass).replaceAll('_', ' ')}) since ${new Date(m.externalWait.since).toLocaleString()}. Saved: inputs, completed steps and your last checkpoint. No automatic retry. Use Resume when the service is available.` : null, error: m.error || null, lastEvent: m.history.at(-1) || null };
}
export const storageBanner = s => s ? `${s.durable ? 'Saved on this server' : 'Not durable'} · scope: ${s.scope}. ${s.note}` : 'Storage status unknown.';
// ---- Phase D.4A: file/workspace helpers (pure, unit-tested) ----
export const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;
export const bytesLabel = n => !Number.isFinite(n) ? '—' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;
/** Client-side pre-check only; the server re-validates everything. */
export function validateUpload(file) { if (!file) return 'Choose a ZIP file.'; if (!/\.zip$/i.test(file.name || '')) return 'Only .zip project archives are accepted.'; if (!file.size) return 'The file is empty.'; if (file.size > MAX_UPLOAD_BYTES) return `This route accepts up to ${bytesLabel(MAX_UPLOAD_BYTES)}; this file is ${bytesLabel(file.size)}. Larger uploads are not built yet.`; return null; }
export async function sha256Hex(buf) { const d = await globalThis.crypto.subtle.digest('SHA-256', buf); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join(''); }
export function toBase64(buf) { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return globalThis.btoa(s); }
export function fromBase64(b64) { const s = globalThis.atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
export const REASON_TEXT = { path_traversal: 'unsafe path (..)', absolute_path: 'absolute path', drive_path: 'drive path', backslash: 'backslash in name', encoded_traversal: 'encoded traversal', symlink: 'symbolic link', special_file: 'special file', encrypted: 'encrypted entry', unsupported_compression: 'unsupported compression', duplicate_path: 'duplicate path', entry_too_large: 'entry too large', compression_ratio: 'suspicious compression ratio', sensitive_filename: 'credential-type filename', credential_like_content: 'contains credential-like text', dependency_or_build_output: 'dependency/build output', nested_archive_not_expanded: 'nested archive (not opened)', file_too_large: 'file too large', file_count_limit: 'file-count limit' };
export const reasonText = r => REASON_TEXT[r] || String(r || 'excluded').replaceAll('_', ' ');
export const EVIDENCE_TEXT = { no_approved_plan: 'No approved plan yet', no_edits: 'Approved plan, no edits yet', unreviewed: 'Edited, NOT independently reviewed', review_passed_tests_blocked: 'Independent CORE-task review PASSED. Project tests BLOCKED (no sandbox), so this is review evidence only', human_review_passed_tests_blocked: 'Human review (your own account) PASSED — not independently verified. Project tests BLOCKED', blocked_uncertain_edit: 'BLOCKED: an edit batch has an unproven outcome — verify or revert it', blocked: 'BLOCKED by a FAIL/CONFLICT/NOT TESTED review' };
export const evidenceText = k => EVIDENCE_TEXT[k] || 'Unknown';
export function changeCounts(ch) { return ch ? { created: ch.created.length, modified: ch.modified.length, deleted: ch.deleted.length, unchanged: ch.unchanged.length } : null; }
export const parseScope = text => String(text || '').split(/\r?\n|,/).map(s => s.trim()).filter(Boolean);
export const canEditPath = (plan, path) => !!plan && plan.status === 'approved' && plan.scope.some(s => s.endsWith('/') ? path.startsWith(s) : path === s);
export const fileApi = (api) => ({
  storeInput: (id, name, contentBase64, sha256) => api.act({ action: 'store_input', id, name, contentBase64, sha256 }), artifacts: id => api.act({ action: 'list_artifacts', id }),
  createWorkspace: (id, blobId) => api.act({ action: 'create_workspace', id, blobId }), status: (id, workspaceId) => api.act({ action: 'workspace_status', id, workspaceId }), read: (id, workspaceId, path) => api.act({ action: 'workspace_read', id, workspaceId, path }),
  propose: (id, workspaceId, summary, scope, steps) => api.act({ action: 'propose_plan', id, workspaceId, summary, scope, steps }), planFromTask: (id, workspaceId, taskId) => api.act({ action: 'plan_from_task', id, workspaceId, taskId }), reconcile: (id, workspaceId, batchId, mode) => api.act({ action: 'reconcile_batch', id, workspaceId, batchId, mode }), approve: (id, workspaceId, planId, reject = false) => api.act({ action: 'approve_plan', id, workspaceId, planId, confirm: true, reject }),
  pipeline: (id, workspaceId) => api.act({ action: 'pipeline_status', id, workspaceId }), analyze: (id, workspaceId) => api.act({ action: 'analyze_project', id, workspaceId }),
  previewCore: (id, workspaceId, planId, taskId) => api.act({ action: 'preview_core_edits', id, workspaceId, planId, taskId }), applyCore: (id, workspaceId, planId, taskId, expected) => api.act({ action: 'apply_core_edits', id, workspaceId, planId, taskId, expected }),
  edit: (id, workspaceId, planId, path, content) => api.act({ action: 'apply_edits', id, workspaceId, planId, edits: [{ path, content }] }), review: (id, workspaceId, planId, name, verdict, notes) => api.act({ action: 'record_review', id, workspaceId, planId, name, verdict, notes }), reviewByTask: (id, workspaceId, planId, reviewerTaskId) => api.act({ action: 'record_review', id, workspaceId, planId, reviewerTaskId }),
  changeStatus: (id, workspaceId) => api.act({ action: 'change_status', id, workspaceId }), coreContext: (id, workspaceId) => api.act({ action: 'core_context', id, workspaceId }), release: (id, workspaceId, rootName) => api.act({ action: 'package_release', id, workspaceId, rootName }),
  download: (id, blobId) => api.act({ action: 'download_artifact', id, blobId }), cleanup: id => api.act({ action: 'cleanup_mission', id, confirm: true }), linkTask: (id, taskId) => api.act({ action: 'link_task', id, taskId })
});

/** Authoritative artifact role: server `role` when present, else derived from `kind` (older stored metadata). */
export const artifactRole = a => a?.role || (a?.kind === 'manifest' ? 'release_manifest' : a?.kind === 'output' ? 'release_archive' : 'input_archive');
export const artifactMime = a => artifactRole(a) === 'release_manifest' ? 'application/json' : 'application/zip';
export const artifactLabel = a => ({ release_manifest: 'Manifest', release_archive: 'Release ZIP', input_archive: 'Input ZIP' }[artifactRole(a)]);

// Storage status view-model (pure, unit-tested). The server computes the state from the ACTIVE adapter + a live check; this only presents it.
const TONE = { durable_shared: 'ok', healthy: 'ok', local_only: 'warn', degraded: 'warn', configured_unreachable: 'warn', not_configured: 'warn', failed: 'bad' };
export const storageBadge = r => { if (!r || !r.status) return { tone: 'warn', title: 'Storage status unknown', lines: [] }; const c = r.capabilities || {};
  return { tone: TONE[r.status] || 'warn', title: r.label, lines: [`Adapter: ${c.adapter || 'unknown'}${c.usedByApplication ? ' (in use)' : ' (NOT in use)'}`, `Durable: ${c.durable ? 'yes' : 'no'} · Shared across instances: ${c.sharedAcrossInstances === 'global' ? 'yes' : c.sharedAcrossInstances === 'same-host' ? 'same host only' : 'no (this process only)'}`, `Atomic updates: ${c.atomicCompareAndSet ? 'yes' : 'no'} · Recovery: ${c.recovery ? 'yes' : 'no'}`, r.health ? `Reachable: ${r.health.reachable ? 'yes' : 'no'}${r.health.failureClass ? ` · last failure: ${r.health.failureClass}` : ''}${r.health.lastSuccessAt ? ` · last success: ${new Date(r.health.lastSuccessAt).toLocaleTimeString()}` : ''}` : 'Reachability: not checked', r.verifiedLive ? 'Live-verified' : 'Not a live-service certification: this is a status check only.'] }; };

// ---- Phase 4.2f: interrupted-import recovery view-model (pure, unit-tested; the panel only renders it). Wording follows the REAL journal state model.
// Recovery here is write-ahead journal + READ-BASED reconciliation. It is never described as an atomic rollback.
export const journalView = j => {
  const o = j?.ops || {}; const rb = j?.rollback || null; const facts = [`${o.confirmed || 0} written`, `${o.skippedIdentical || 0} unchanged`, `${o.intent || 0} outcome unknown`, `${o.conflict || 0} conflict(s)`, `${o.planned || 0} never applied`];
  let title, tone = 'warn', text;
  if (j?.importRunning) { title = 'Import still running'; text = 'The import holds a live lease, so nothing can be recovered yet. Refresh in about a minute.'; }
  else if (rb?.running) { title = 'Rollback running'; text = 'A rollback of this import is in progress. Refresh in about a minute.'; }
  else if (j?.status === 'rollback_incomplete') { title = 'Rollback incomplete'; tone = 'bad'; text = `A rollback stopped or left records it could not safely touch (${(rb?.changedSince || 0) + (rb?.unsupported || 0)} not touched). Nothing was overwritten. Review, then resume the rollback.`; }
  else if (j?.status === 'rolled_back') { title = 'Rolled back'; tone = 'ok'; text = 'This import was undone from the journal. The journal is kept as evidence.'; }
  else if (j?.status === 'complete') { title = 'Imported (complete)'; tone = 'ok'; text = 'Every record was written and checked. You can still undo this import.'; }
  else if (j?.status === 'interrupted') { title = 'Interrupted — journal reconciled'; text = 'The journal was settled from the stored records. Some records were never applied or conflict with newer data. You can undo what was applied.'; }
  else if (j?.status === 'failed') { title = 'Stopped part-way'; tone = 'bad'; text = `The import stopped with "${j.error || 'an error'}". Some writes may have happened. Reconcile first, then decide whether to undo.`; }
  else if (j?.status === 'applying') { title = 'Interrupted — outcome unknown'; tone = 'bad'; text = 'The import was cut off. The journal cannot yet say which writes landed. Reconcile reads the stored records to find out.'; }
  else { title = `Import journal (${String(j?.status || 'unknown').replaceAll('_', ' ')})`; text = 'Unrecognised journal state; nothing will be changed automatically.'; }
  if (j?.needsAttention && tone !== 'bad') tone = 'bad';
  return { id: j?.journalId || '', short: String(j?.journalId || '').slice(0, 14), title, tone, text, facts, needsAttention: !!j?.needsAttention, interrupted: !!j?.interrupted, canRecover: !!j?.canRecover && !j?.importRunning && !rb?.running, canRollback: !!j?.canRollback && !j?.importRunning && !rb?.running, when: j?.startedAt ? new Date(j.startedAt).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : 'unknown time' };
};
const lines = (label, b) => (b && b.total ? [`${label}: ${b.total}${b.items?.length ? ` (${b.items.slice(0, 3).join(', ')}${b.total > 3 ? ', …' : ''})` : ''}`] : []);
/** Text for the preview step. kind: 'recover' | 'rollback'. Read-only snapshot; the server re-reads every record when it acts. */
export const previewLines = (kind, p) => {
  if (!p) return [];
  if (kind === 'recover') { const ops = p.recover?.ops || []; const c = k => ops.filter(x => x.predicted === k).length; return [`Reconcile reads ${ops.length} record(s) whose write outcome is unknown: ${c('applied')} appear applied, ${c('not_applied')} not applied, ${c('conflict')} conflict.`, 'This only updates the journal. It does not change your data.', 'Snapshot only — the records are read again when you confirm.']; }
  const r = p.rollback || {}; return [...lines('Would restore previous values', r.wouldRestore), ...lines('Would remove records this import created', r.wouldRemove), ...lines('Will leave untouched (changed since the import)', r.leaveChanged), ...lines('Already restored', r.alreadyRestored), ...lines('Never applied by this import', r.notAppliedByImport), ...lines('Cannot be undone on this storage', r.unsupported), 'Rollback changes your data one record at a time. It is resumable but NOT atomic.', 'Snapshot only — the records are read again when you confirm.'];
};
/** Honest result text. `persisted` comes from re-reading the stored journal: true = stored status matches, false = it does not, null = could not re-read. */
export const outcomeView = (kind, r) => {
  const st = String(r?.status || 'unknown').replaceAll('_', ' '); const nt = (r?.changedSince?.length || 0) + (r?.unsupported?.length || 0);
  const body = kind === 'rollback' ? `Rollback result: ${st} — ${r?.restored?.length || 0} restored, ${r?.removed?.length || 0} removed, ${nt} not touched.${r?.error ? ` It was interrupted (${r.error}); run it again to resume — finished steps are not repeated.` : ''}` : `Recovery result: journal is now "${st}" — ${(r?.reconciled || []).length} record(s) reconciled${(r?.pending || []).length ? `, ${r.pending.length} still not applied or in conflict` : ''}.`;
  if (r?.persisted === true) return { tone: nt || r?.error ? 'warn' : 'ok', text: `${body} Saved: the stored journal shows this status.`, persisted: true };
  if (r?.persisted === false) return { tone: 'bad', text: `${body} NOT confirmed: the stored journal does not show this status. Nothing is claimed as done — press Refresh and review.`, persisted: false };
  return { tone: 'warn', text: `${body} Could not re-read the journal to confirm it was saved. Press Refresh before relying on this.`, persisted: null };
};
export const recoveryErrorView = e => {
  const c = e?.code; const base = 'Nothing is claimed as recovered. Press Refresh to see the stored state.';
  if (c === 'storage_quota_exhausted') return { tone: 'bad', text: `Storage is at its free-plan limit, so this action could not run. ${base}` };
  if (['import_in_progress', 'rollback_in_progress', 'journal_conflict'].includes(c)) return { tone: 'warn', text: `Another recovery is running or the journal just changed (${c}). ${base}` };
  if (c === 'journal_not_found') return { tone: 'warn', text: `That journal no longer exists. ${base}` };
  if (e?.status === 401 || e?.status === 403) return { tone: 'bad', text: 'You are signed out or not allowed to do this. Sign in again.' };
  return { tone: 'bad', text: `${e?.message || 'Request failed'}${c ? ` (${c})` : ''}. ${base}` };
};

// Phase 4.2m: human wording for records an import will NOT restore. Every reason the server can report has a plain explanation; an unknown reason is still shown (never silently dropped).
export const EXCLUSION_TEXT = {
  active_grant_not_restored: 'active permission grants (re-create them with your approval)',
  task_pending_approval_not_restored: 'tasks waiting for your approval (a restored approval is never executable — start the task again)',
  idem_task_not_restored: 'request records that point at a task that is not restored',
  idem_running_claim_not_restored: 'requests that were in progress (retry them)',
  mission_active_lease_not_restored: 'missions that were running when the backup was made',
  orun_unfinished_run_not_restored: 'orchestration runs that had not finished'
};
export function summarizeExcluded(excluded) {
  const list = Array.isArray(excluded) ? excluded : []; if (!list.length) return '';
  const counts = new Map(); for (const x of list) counts.set(x?.reason, (counts.get(x?.reason) || 0) + 1);
  const parts = [...counts].map(([r, n]) => `${n} × ${EXCLUSION_TEXT[r] || String(r || 'excluded').replaceAll('_', ' ')}`);
  return `${list.length} record(s) will NOT be restored: ${parts.join('; ')}.`;
}
