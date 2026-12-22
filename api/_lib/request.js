// Request validation for every endpoint (CSRF policy + content type + size). Policy (Phase 3.3, documented in SECURITY.md):
//  1. Sec-Fetch-Site (sent by every modern browser, cannot be forged by page script):
//       same-origin | none  -> continue;   cross-site | same-site | anything else -> 403.   Absent -> continue (older browser / non-browser client).
//  2. Origin present: must parse AND its host must equal the Host header, otherwise 403 ("null", garbage and other sites all fail).
//  3. Origin absent: browsers always send Origin on cross-origin and on same-origin POST, so a missing Origin means a non-browser client,
//     which has no ambient cookies to abuse. It is accepted by default; set REQUIRE_ORIGIN=1 to reject it on state-changing methods.
//  4. State-changing request bodies must be JSON when a Content-Type is sent (blocks form/text-plain CSRF encodings): 415 otherwise.
//  5. Body size limit: 413.
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
export function validateRequest(req, res, maxBytes, env = process.env) {
  const h = req.headers || {}; const origin = h.origin; const host = h.host; const method = String(req.method || 'GET').toUpperCase();
  const site = h['sec-fetch-site'];
  if (site !== undefined && !['same-origin', 'none'].includes(String(site).toLowerCase())) { res.status(403).json({ error: 'Cross-site requests are not allowed.', code: 'cross_site' }); return false; }
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (!host || parsed.host.toLowerCase() !== String(host).toLowerCase()) { res.status(403).json({ error: 'Cross-origin requests are not allowed.' }); return false; }
    } catch { res.status(403).json({ error: 'Invalid request origin.' }); return false; }
  } else if (!SAFE.has(method) && env.REQUIRE_ORIGIN === '1') {
    res.status(403).json({ error: 'Origin header required.', code: 'missing_origin' }); return false;
  }
  if (!SAFE.has(method)) {
    const ct = h['content-type'];
    if (ct !== undefined && !/^application\/json\s*(;|$)/i.test(String(ct))) { res.status(415).json({ error: 'Content-Type must be application/json.', code: 'unsupported_media_type' }); return false; }
  }
  let size = 0;
  try { size = Buffer.byteLength(JSON.stringify(req.body ?? null), 'utf8'); }
  catch { res.status(400).json({ error: 'Invalid request body.' }); return false; }
  if (size > maxBytes) { res.status(413).json({ error: `Request body exceeds the ${Math.floor(maxBytes / 1024)} KB limit.` }); return false; }
  return true;
}
