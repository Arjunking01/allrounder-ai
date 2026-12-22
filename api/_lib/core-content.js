// Phase D.4 (3.9L) — server-verifiable provenance for CORE-generated file CONTENT.
// The client never supplies content for this path. The server re-reads the stored CORE task record (session-owned, mission-linked,
// completed, not FAIL/CONFLICT) and extracts the complete-file `content` of the `coding` result. What this PROVES: the bytes equal what the
// server-held task record contains. What it does NOT prove: that the code is correct, safe or tested, nor which human/model wrote it beyond the
// routing metadata the task record carries. Correctness comes only from approval + independent review + (blocked) deterministic tests.
import { createHash } from 'node:crypto';
import { checkEntryName } from './zip-inspector.js';
import { isSensitiveName, SKIP_DIR } from './workspace-engine.js';
import { hasSecretContent } from './project-inventory.js';
const sha = b => createHash('sha256').update(b).digest('hex');
export const CORE_CONTENT_LIMITS = { files: 20, bytesPerFile: 200_000 };
export const PROVENANCE_KIND = 'server_task_record';
const e = (code, message, status = 400, details) => Object.assign(new Error(message), { code, status, details });
/** Returns { items, rejected, source }. Never throws for a single bad entry (it is listed in `rejected`); throws when the task cannot be a source at all. */
export function extractCoreContent(task, { inScope }) {
  if (!task || task.state !== 'completed') throw e('task_not_complete', `The CORE task is "${task?.state || 'missing'}", not completed.`, 409);
  if (task.verification?.some?.(v => ['FAIL', 'CONFLICT'].includes(v.status))) throw e('task_verification_failed', 'The CORE task has a failed or conflicting verification.', 409);
  const idx = (task.results || []).findIndex(r => r.agent === 'coding' && r.status === 'ok'); if (idx < 0) throw e('no_coding_output', 'The CORE task has no successful coding result.', 422);
  const changes = Array.isArray(task.results[idx].value?.changes) ? task.results[idx].value.changes : []; const items = [], rejected = [], seen = new Set();
  for (const c of changes.slice(0, 200)) {
    const raw = typeof c?.file === 'string' ? c.file : ''; const nm = checkEntryName(raw, 240); const label = raw.slice(0, 80);
    if (typeof c?.content !== 'string') { rejected.push({ path: label, reason: c?.diff ? 'diff_only_not_applied' : 'no_content' }); continue; }
    if (!nm.ok || raw.endsWith('/')) { rejected.push({ path: label, reason: nm.reason || 'directory' }); continue; }
    if (isSensitiveName(nm.name) || SKIP_DIR.test(nm.name)) { rejected.push({ path: nm.name, reason: 'protected_path' }); continue; }
    if (!inScope(nm.name)) { rejected.push({ path: nm.name, reason: 'out_of_scope' }); continue; }
    if (seen.has(nm.name)) { rejected.push({ path: nm.name, reason: 'duplicate_path' }); continue; } seen.add(nm.name);
    if (c.content.includes('[REDACTED]')) { rejected.push({ path: nm.name, reason: 'contains_redaction_marker' }); continue; }
    if (c.content.includes('\u0000')) { rejected.push({ path: nm.name, reason: 'binary_content' }); continue; }
    if (hasSecretContent(c.content)) { rejected.push({ path: nm.name, reason: 'credential_like_content' }); continue; }
    const data = Buffer.from(c.content); if (data.length > CORE_CONTENT_LIMITS.bytesPerFile) { rejected.push({ path: nm.name, reason: 'file_too_large' }); continue; }
    if (items.length >= CORE_CONTENT_LIMITS.files) { rejected.push({ path: nm.name, reason: 'too_many_files' }); continue; }
    items.push({ path: nm.name, content: c.content, newSha: sha(data), bytes: data.length, summary: String(c.summary || '').slice(0, 300) });
  }
  return { items, rejected, source: { taskId: task.id, resultIndex: idx, agent: 'coding', model: task.routing?.model || null, providerId: task.routing?.providerId || null, modelRecorded: !!task.routing?.model } };
}
