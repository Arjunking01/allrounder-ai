// POST /api/sheets-reconcile {operationId} — evidence-based reconciliation of an unresolved Sheets write. READ-ONLY toward Google; never writes.
import { validateRequest } from './_lib/request.js';
import { requireSession } from './_lib/auth.js';
import { reconcileOperation } from './_lib/sheets.js';
import { getTaskStore } from './_lib/task-store.js';
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  if (!validateRequest(req, res, 2048)) return;
  const sid = await requireSession(req, res); if (!sid) return;
  const id = req.body?.operationId; if (typeof id !== 'string') return res.status(400).json({ error: 'operationId is required.', code: 'invalid_operation_id' });
  try { return res.status(200).json({ ...(await reconcileOperation(id, { env: process.env, adapter: getTaskStore().a })), wroteToGoogle: false }); }
  catch (e) { return res.status(e.status || 502).json({ error: e.code ? e.message : 'Reconciliation failed.', code: e.code || 'reconcile_failed', wroteToGoogle: false }); }
}
