// Stateless, signed approval tokens. Bound to: session id + task id + tool id + exact argument fingerprint + scope + expiry + unique nonce.
// A token alone is NOT an approval workflow: single use is enforced by approvals.js, which atomically consumes the nonce
// in the task store (truly cross-instance only when the adapter is a shared store; see docs/PHASE-3.2-STORAGE.md).
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import { fingerprint } from '../../src/lib/agents/gateway.js';
const sign = v => createHmac('sha256', process.env.SESSION_SECRET || 'missing-session-secret').update(v).digest('hex');
export function issueApprovalToken({ sid, toolId, args, taskId, scope, approvalId, nonce, expiresAt, now = Date.now(), ttlMs = 120000 }) {
  if (!sid || !process.env.SESSION_SECRET) throw new Error('Cannot issue approval without a session and server secret.');
  const body = { sid, toolId, fp: fingerprint(toolId, args), exp: expiresAt ?? now + ttlMs, n: nonce || randomBytes(16).toString('hex') }; // nonce/expiresAt overrides exist only to re-sign an already-issued approval for its owner (page reload)
  if (taskId) body.tid = taskId; if (scope) body.scope = scope; if (approvalId) body.aid = approvalId;
  const payload = Buffer.from(JSON.stringify(body)).toString('base64url');
  return `${payload}.${sign(payload)}`;
}
export function verifyApprovalToken(token, { sid, toolId, args, taskId, scope, approvalId, now = Date.now() }) {
  if (typeof token !== 'string' || token.length > 2048 || !process.env.SESSION_SECRET) return { ok: false, reason: 'invalid_token' };
  const [payload, sig] = token.split('.');
  if (!payload || !/^[a-f0-9]{64}$/.test(sig || '')) return { ok: false, reason: 'invalid_token' };
  const a = Buffer.from(sig), b = Buffer.from(sign(payload));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: 'invalid_token' };
  let p; try { p = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { return { ok: false, reason: 'invalid_token' }; }
  if (!p || typeof p !== 'object') return { ok: false, reason: 'invalid_token' };
  if (p.exp <= now) return { ok: false, reason: 'expired' };
  if (p.sid !== sid) return { ok: false, reason: 'different_session' };
  if (p.toolId !== toolId) return { ok: false, reason: 'different_tool' };
  if ((p.tid || null) !== (taskId || null)) return { ok: false, reason: 'different_task' };
  if ((p.scope || null) !== (scope || null)) return { ok: false, reason: 'different_scope' };
  if ((p.aid || null) !== (approvalId || null)) return { ok: false, reason: 'different_approval' };
  if (p.fp !== fingerprint(toolId, args)) return { ok: false, reason: 'arguments_changed' };
  return { ok: true, nonce: p.n };
}
