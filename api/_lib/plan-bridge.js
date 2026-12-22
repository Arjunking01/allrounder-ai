// 3.9K.2 — turn a COMPLETED CORE task record into a validated change-control plan proposal. Model output is UNTRUSTED:
// every path is re-validated against the real workspace; deletions are never inferred; diffs are never applied; scope = exact paths only (CORE cannot widen it).
import { checkEntryName } from './zip-inspector.js';
import { isSensitiveName, SKIP_DIR } from './workspace-engine.js';
const e = (code, message, status = 400, details) => Object.assign(new Error(message), { code, status, details });
const MAX_FILES = 30;
const NOT_READY = { awaiting_approval: 'CORE is waiting for your approval in the CORE workspace first.', requires_user_input: 'CORE needs your input before a plan exists.', blocked: 'CORE was blocked and produced no plan.', failed: 'The CORE task failed; no plan was created.', cancelled: 'The CORE task was cancelled.', running: 'The CORE task is still running.', verifying: 'The CORE task is still verifying.', created: 'The CORE task has not run yet.', planned: 'The CORE task has not run yet.' };
const okValue = (task, agent) => (task.results || []).find(r => r.agent === agent && r.status === 'ok')?.value || null;
const str = (v, n) => String(v ?? '').slice(0, n);
export function buildPlanFromTask(task, workspaceFiles) {
  if (task.state !== 'completed') throw e('task_not_complete', NOT_READY[task.state] || `The CORE task is "${task.state}".`, 409, { state: task.state });
  if (task.verification?.some?.(v => ['FAIL', 'CONFLICT'].includes(v.status))) throw e('task_verification_failed', 'The CORE task has a failed or conflicting verification; no plan was created.', 409);
  const planning = okValue(task, 'planning'), coding = okValue(task, 'coding'); if (!planning && !coding) throw e('no_structured_output', 'The CORE task produced no planning or coding output to turn into a plan.', 422);
  const have = new Set(workspaceFiles), bad = [], modify = [], create = [], summaries = {};
  const changes = Array.isArray(coding?.changes) ? coding.changes.slice(0, 200) : []; if (changes.length > MAX_FILES) bad.push({ path: '(many)', reason: `more than ${MAX_FILES} files` });
  for (const c of changes.slice(0, MAX_FILES)) { const raw = typeof c?.file === 'string' ? c.file : ''; const nm = checkEntryName(raw, 240); if (!nm.ok || raw.endsWith('/')) { bad.push({ path: str(raw, 80), reason: nm.reason || 'directory' }); continue; } if (isSensitiveName(nm.name) || SKIP_DIR.test(nm.name)) { bad.push({ path: nm.name, reason: 'protected_path' }); continue; } if (modify.includes(nm.name) || create.includes(nm.name)) continue; (have.has(nm.name) ? modify : create).push(nm.name); summaries[nm.name] = str(c.summary, 300); }
  if (bad.length) throw e('plan_invalid', `The CORE output referenced ${bad.length} unsafe or invalid path(s); no plan was created.`, 422, { rejected: bad });
  if (!modify.length && !create.length) throw e('plan_empty', 'The CORE output named no files to change; no plan was created.', 422);
  const summary = [str(planning?.objective, 300), str(planning?.recommendation, 900)].filter(Boolean).join(' — ') || `CORE proposed changes to ${modify.length + create.length} file(s).`;
  const steps = [...modify.map(p => `modify ${p}: ${summaries[p]}`), ...create.map(p => `create ${p}: ${summaries[p]}`)].slice(0, 30);
  return { summary, scope: [...modify, ...create], steps, extra: { schema: 'core-plan-1', files_to_modify: modify, files_to_create: create, files_to_delete: [], verification_plan: (Array.isArray(planning?.verificationCriteria) ? planning.verificationCriteria : []).slice(0, 10).map(x => str(x, 200)), risks: (task.warnings || []).slice(0, 10).map(x => str(x, 200)), required_approval: 'user', diffsIgnored: changes.filter(c => c?.diff && typeof c?.content !== 'string').length, contentProposed: changes.filter(c => typeof c?.content === 'string').map(c => String(c.file).slice(0, 240)).slice(0, 30), note: 'Deletions are never inferred. Diffs are never applied. Complete-file content, if present, is previewed and applied only after the user reviews its checksums (preview_core_edits / apply_core_edits).' } };
}
