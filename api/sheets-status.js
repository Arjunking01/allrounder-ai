// GET /api/sheets-status[?probe=1] — secret-free configuration check; probe=1 additionally performs a real, read-only authentication + metadata call.
import { validateRequest } from './_lib/request.js';
import { requireSession } from './_lib/auth.js';
import { publicSheetsStatus, sheetsProbe } from './_lib/sheets.js';
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
  if (!validateRequest(req, res, 1024)) return;
  const sid = await requireSession(req, res); if (!sid) return;
  const status = publicSheetsStatus(process.env);
  if (req.query?.probe === '1' && status.configured) return res.status(200).json({ ...status, connection: await sheetsProbe(process.env) });
  return res.status(200).json({ ...status, connection: { ok: null, note: 'NOT TESTED. Call with ?probe=1 to test authentication and read access.' } });
}
