import { clearSession, revokeCurrentSession } from './_lib/auth.js';
import { validateRequest } from './_lib/request.js';

// Logout (a) revokes the session id in the ACTIVE task store and (b) clears the browser cookie.
// `revocation` tells the caller how far (a) reaches: 'process-local' (memory adapter, e.g. Vercel default) means a copied cookie may
// still work on other server instances until it expires; 'same-host' / 'global' depend on the configured adapter.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  if (!validateRequest(req, res, 1024)) return;
  let revocation = 'none'; let revocationRecorded = false;
  try { const r = await revokeCurrentSession(req); revocation = r.effective; revocationRecorded = Boolean(r.revoked); } catch { revocation = 'unavailable'; }
  clearSession(res); // the browser cookie is always cleared, even when revocation storage fails
  // cookieCleared: this browser forgot the cookie. revocationRecorded: the ACTIVE adapter stored the revocation; its reach is `revocation`.
  // A copied cookie is only invalidated within that scope ('unavailable' = nothing was recorded at all).
  return res.status(200).json({ ok: true, cookieCleared: true, revocationRecorded, revocation });
}
