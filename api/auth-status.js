import { checkSession, VERIFICATION_UNAVAILABLE } from './_lib/auth.js';
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
  const configured = Boolean(process.env.APP_PASSWORD && process.env.SESSION_SECRET);
  const usernameRequired = Boolean(process.env.APP_USERNAME && String(process.env.APP_USERNAME).trim());
  const r = await checkSession(req);
  // Unavailable is NOT "signed out": the client keeps its state and shows a temporary error.
  if (r.status === 'unavailable') return res.status(503).json({ ...VERIFICATION_UNAVAILABLE, authenticated: null, configured, usernameRequired });
  return res.status(200).json({ authenticated: r.status === 'authenticated', configured, usernameRequired });
}
