import { validateRequest } from './_lib/request.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { setSession, revokeCurrentSession, getSessionInfo } from './_lib/auth.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
  if (!validateRequest(req, res, 4096)) return;
  if (!process.env.APP_PASSWORD || !process.env.SESSION_SECRET) return res.status(503).json({ error: 'App owner setup is incomplete. Configure APP_PASSWORD and SESSION_SECRET.' });
  const expectedUser = process.env.APP_USERNAME ? String(process.env.APP_USERNAME).trim() : '';
  const suppliedUser = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const supplied = typeof req.body?.password === 'string' ? req.body.password : '';
  if (expectedUser && (!suppliedUser || suppliedUser.length > 256)) return res.status(400).json({ error: 'Enter a valid username and password.' });
  if (!supplied || supplied.length > 1024) return res.status(400).json({ error: expectedUser ? 'Enter a valid username and password.' : 'Enter a valid app password.' });
  const expected = String(process.env.APP_PASSWORD);
  // Compare fixed-length HMAC digests so neither content nor length differences leak through timing.
  const digest = value => createHmac('sha256', String(process.env.SESSION_SECRET)).update(value).digest();
  const passwordOk = timingSafeEqual(digest(supplied), digest(expected));
  const userOk = expectedUser ? timingSafeEqual(digest(suppliedUser), digest(expectedUser)) : true;
  if (!passwordOk || !userOk) {
    // Friction only: serverless instances do not share memory, so this is NOT a global rate limit.
    const delay = Number(process.env.LOGIN_FAILURE_DELAY_MS ?? 400);
    if (Number.isFinite(delay) && delay > 0) await new Promise(resolve => setTimeout(resolve, Math.min(delay, 2000)));
    return res.status(401).json({ error: expectedUser ? 'Incorrect username or password.' : 'Incorrect password.' });
  }
  // Rotation policy (fail closed): a presented, signature-valid session MUST be revoked before a new one is issued.
  // If the revocation store is unavailable we issue nothing and say so; we never claim rotation that did not happen.
  let rotation = 'no_previous_session';
  if (getSessionInfo(req)) {
    try { rotation = (await revokeCurrentSession(req)).revoked ? 'previous_session_revoked' : 'previous_session_not_revoked'; }
    catch { return res.status(503).json({ error: 'Sign-in could not safely replace your previous session because session storage is unavailable. No new session was issued. Try again in a moment.', code: 'session_verification_unavailable', retryable: true }); }
  }
  setSession(res);
  return res.status(200).json({ ok: true, rotation });
}
