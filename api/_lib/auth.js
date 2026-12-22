import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import { getTaskStore } from './task-store.js';

const COOKIE = 'arai_session';
const DAY = 60 * 60 * 24;

function signature(value) {
  return createHmac('sha256', process.env.SESSION_SECRET || 'missing-session-secret').update(value).digest('hex');
}

/** Deterministic stable owner id derived from server secret (never from password). Decouples data ownership from per-login sessionId. */
export function deriveOwnerId(env = process.env) {
  if (!env.SESSION_SECRET) return null;
  const label = (env.APP_USERNAME && String(env.APP_USERNAME).trim()) || 'primary';
  return createHmac('sha256', String(env.SESSION_SECRET)).update(`allrounder-ai:owner:v1:${label}`).digest('hex').slice(0, 24);
}

function token() {
  const iat = Math.floor(Date.now() / 1000);
  const oid = deriveOwnerId();
  const body = { v: 1, iat, exp: iat + 7 * DAY, sid: randomBytes(12).toString('hex'), ...(oid ? { oid } : {}) };
  const payload = Buffer.from(JSON.stringify(body)).toString('base64url');
  return `${payload}.${signature(payload)}`;
}

function valid(value) {
  if (!value || !process.env.SESSION_SECRET) return false;
  if (typeof value !== 'string' || value.length > 1024) return false;
  const parts = value.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !/^[a-f0-9]{64}$/.test(sig)) return false;
  const expected = signature(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString()).exp > Date.now() / 1000; }
  catch { return false; }
}

/** Single source of truth for cookie attributes (tested). Secure is mandatory in production. */
export function cookieHeader(value, maxAge, env = process.env) {
  const secure = env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${COOKIE}=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
export function setSession(res) { res.setHeader('Set-Cookie', cookieHeader(token(), 7 * DAY)); }
export function clearSession(res) { res.setHeader('Set-Cookie', cookieHeader('', 0)); }

export function isAuthenticated(req) {
  const raw = req.headers.cookie || '';
  const item = raw.split(';').map(v => v.trim()).find(v => v.startsWith(`${COOKIE}=`));
  return valid(item?.slice(COOKIE.length + 1));
}

export function requireAuth(req, res) {
  if (isAuthenticated(req)) return true;
  res.status(401).json({ error: 'Please sign in to use ALLROUNDER AI.', code: 'session_required' });
  return false;
}

/** Opaque per-login session id (signed inside the cookie). Used to bind tasks/approvals to the session that created them. */
export function getSessionId(req) {
  if (!isAuthenticated(req)) return null;
  const raw = req.headers.cookie || '';
  const item = raw.split(';').map(v => v.trim()).find(v => v.startsWith(`${COOKIE}=`));
  try { const sid = JSON.parse(Buffer.from(item.slice(COOKIE.length + 1).split('.')[0], 'base64url').toString()).sid; return typeof sid === 'string' && /^[a-f0-9]{24}$/.test(sid) ? sid : null; }
  catch { return null; }
}

function readCookie(req) { const item = (req.headers?.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(`${COOKIE}=`)); return item?.slice(COOKIE.length + 1); }
/** Signature- and expiry-valid session payload ({ sid, exp, iat }) or null. Does NOT consult the revocation list. */
export function getSessionInfo(req) {
  const raw = readCookie(req); if (!valid(raw)) return null;
  try { const p = JSON.parse(Buffer.from(raw.split('.')[0], 'base64url').toString()); return typeof p.sid === 'string' && /^[a-f0-9]{24}$/.test(p.sid) ? { sid: p.sid, oid: typeof p.oid === 'string' && /^[a-f0-9]{24}$/.test(p.oid) ? p.oid : null, exp: p.exp, iat: p.iat ?? null } : null; }
  catch { return null; }
}
/** Four distinct outcomes (never collapsed into a boolean):
 *  { status: 'authenticated', sid } | { status: 'invalid' } (bad signature / expired / no cookie)
 *  | { status: 'revoked' } | { status: 'unavailable' } (revocation store could not be queried: FAIL CLOSED). */
export async function checkSession(req, store = getTaskStore()) {
  const info = getSessionInfo(req); if (!info) return { status: 'invalid' };
  try { if (await store.isSessionRevoked(info.sid)) return { status: 'revoked' }; }
  catch (e) { return { status: 'unavailable', failureClass: typeof e?.code === 'string' ? e.code : null, locallyHalted: e?.locallyHalted === true }; }
  return { status: 'authenticated', sid: info.sid };
}
/** Session id when fully verified, otherwise null. An unavailable revocation store yields null (fail closed), never a session. */
export async function authenticate(req, store = getTaskStore()) { const r = await checkSession(req, store); return r.status === 'authenticated' ? r.sid : null; }
export const VERIFICATION_UNAVAILABLE = { error: 'Your session could not be verified right now. Nothing was run and you are still signed in. Try again in a moment.', code: 'session_verification_unavailable', retryable: true };
/** Async guard for every authenticated endpoint. Returns the session id, or writes 401 (sign in) / 503 (verification unavailable) and returns null. */
export async function requireSession(req, res) {
  const r = await checkSession(req);
  if (r.status === 'authenticated') return r.sid;
  if (r.status === 'unavailable' && r.failureClass === 'storage_quota_exhausted') { // still FAIL CLOSED (no session is accepted, nothing runs) but tell the truth instead of a generic retry hint
    res.status(503).json({ error: 'Storage free-plan quota is exhausted, so your session could not be verified and nothing was run. You are still signed in. No automatic retry will run; resume after the quota resets or the owner changes the storage plan.', code: 'storage_quota_exhausted', retry: false, locallyHalted: r.locallyHalted === true, pause: { attempted: false, persisted: false, reason: 'session_unverifiable' } }); return null;
  }
  if (r.status === 'unavailable') { res.setHeader?.('Retry-After', '5'); res.status(503).json(VERIFICATION_UNAVAILABLE); return null; }
  res.status(401).json({ error: 'Please sign in to use ALLROUNDER AI.', code: 'session_required' }); return null;
}
/** Revoke the presented session (logout, or rotation at login). Returns the honest effectiveness of that revocation. */
export async function revokeCurrentSession(req, store = getTaskStore()) {
  const info = getSessionInfo(req); if (!info) return { revoked: false, effective: 'none' };
  const r = await store.revokeSession(info.sid, info.exp); return { revoked: r.revoked, effective: r.effective };
}

/** Stable data owner id when ENABLE_STABLE_OWNER_ID=true; otherwise falls back to per-login sid for full backward compatibility. */
export function resolveOwnerId(info, env = process.env) {
  if (!info?.sid) return null;
  if (env.ENABLE_STABLE_OWNER_ID === 'true') return info.oid || deriveOwnerId(env) || info.sid;
  return info.sid;
}
/** Async guard returning both per-login sessionId (for revocation/approvals) and ownerId (for data ownership). */
export async function requireOwnerSession(req, res, env = process.env) {
  const sid = await requireSession(req, res);
  if (!sid) return null;
  const info = getSessionInfo(req);
  return { sid, ownerId: resolveOwnerId(info || { sid }, env) };
}
