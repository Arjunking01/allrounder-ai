// /api/knowledge — owner-only management of project memory (list / search / correct / delete). CORE itself can only PROPOSE memory changes;
// persistence through CORE needs a per-call approval. This endpoint is the user's own inspect/correct/delete control (an explicit user action).
import { validateRequest } from './_lib/request.js';
import { requireOwnerSession } from './_lib/auth.js';
import { getTaskStore } from './_lib/task-store.js';
import { memoryFor } from './_lib/tool-exec.js';
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) return res.status(405).json({ error: 'Method not allowed.' });
  if (!validateRequest(req, res, 8192)) return;
  const sess = await requireOwnerSession(req, res); if (!sess) return;
  const m = memoryFor(getTaskStore());
  if (req.method === 'GET') { const project = String(req.query?.project || ''); if (!/^[a-z0-9_-]{1,32}$/.test(project)) return res.status(400).json({ error: 'Choose a project.', code: 'invalid_project' }); const q = typeof req.query?.q === 'string' ? req.query.q.slice(0, 200) : ''; return res.status(200).json({ project, entries: q ? await m.retrieve(project, q, 20) : await m.list(project), scope: 'project-only' }); }
  const b = req.body || {};
  if (req.method === 'DELETE') { const r = await m.forget(b.project, b.topic, { provenance: { source: 'user' } }); return res.status(r.ok ? 200 : r.code === 'not_found' ? 404 : 400).json(r); }
  const r = await m.save({ project: b.project, topic: b.topic, value: b.value, kind: b.kind }, { replace: b.replace === true, provenance: { source: 'user' } }); // explicit user action; conflicts need replace:true
  return res.status(r.ok ? 200 : r.code === 'conflict' ? 409 : 400).json(r);
}
