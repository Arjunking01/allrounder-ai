// Phase 4.2l — server-enforced import preview binding (fixes the 4.2k "same conflict key, changed value" and "missing expectedConflicts" defects).
// The server issues a signed, short-lived token at PREVIEW time. It binds: owner, backup-bundle SHA-256 and a SNAPSHOT HASH of exactly what the user was shown
// (each conflicting record's key + version + canonical value hash, plus the records the server will not restore). Apply requires the token for EVERY overwrite approval,
// re-reads the live records, recomputes the snapshot and refuses on ANY difference. A client-supplied conflict list is never trusted (it is ignored).
// Stateless (HMAC), so it is valid on any instance that shares SESSION_SECRET. Replay after a successful import is refused naturally: the snapshot no longer matches.
// The token carries no record values (only hashes), so it exposes nothing sensitive.
import { createHash, createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
export const PREVIEW_TTL_MS = 10 * 60_000; export const PREVIEW_TOKEN_VERSION = 1;
const MAX_TOKEN_CHARS = 2048;
const canon = v => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x));
export const valueHash = v => createHash('sha256').update(canon(v)).digest('hex');
const keyOf = secret => createHmac('sha256', String(secret)).update('allrounder.import-preview.v1').digest();
const sign = (payload, secret) => createHmac('sha256', keyOf(secret)).update(payload).digest('hex');
/** Canonical hash of the approved snapshot. entries: [{ key, version, hash }] (conflicting records as they exist NOW); excluded: [key] (records the server will not restore). Order-independent. */
export function snapshotHash(entries, excluded = []) {
  const e = [...entries].map(x => [String(x.key), x.version === undefined || x.version === null ? null : x.version, String(x.hash)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return createHash('sha256').update(canon({ conflicts: e, excluded: [...excluded].map(String).sort() })).digest('hex');
}
/** Issue a binding. Returns null when no secret is configured (then NO overwrite can ever be approved: fail closed). */
export function issuePreviewToken({ owner, bundleSha256, snap, conflictCount, secret, now = Date.now(), ttlMs = PREVIEW_TTL_MS }) {
  if (!secret || !owner || !bundleSha256 || !snap) return null;
  const id = randomUUID(); const body = { v: PREVIEW_TOKEN_VERSION, id, o: owner, b: bundleSha256, s: snap, c: conflictCount | 0, i: now, x: now + ttlMs };
  const payload = Buffer.from(JSON.stringify(body)).toString('base64url');
  return { token: `${payload}.${sign(payload, secret)}`, previewId: id, expiresAt: body.x };
}
/** Verify signature, version, expiry, owner and bundle. Never throws. Returns { ok, code?, snap?, previewId? }. Codes: preview_required | preview_invalid | preview_expired. */
export function verifyPreviewToken(token, { owner, bundleSha256, secret, now = Date.now() }) {
  if (token === undefined || token === null || token === '') return { ok: false, code: 'preview_required' };
  if (typeof token !== 'string' || token.length > MAX_TOKEN_CHARS || !secret) return { ok: false, code: 'preview_invalid' };
  const parts = token.split('.'); if (parts.length !== 2 || !parts[0] || !/^[a-f0-9]{64}$/.test(parts[1])) return { ok: false, code: 'preview_invalid' };
  const a = Buffer.from(parts[1]); const b = Buffer.from(sign(parts[0], secret)); if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, code: 'preview_invalid' };
  let p; try { p = JSON.parse(Buffer.from(parts[0], 'base64url').toString()); } catch { return { ok: false, code: 'preview_invalid' }; }
  if (!p || p.v !== PREVIEW_TOKEN_VERSION || typeof p.o !== 'string' || typeof p.b !== 'string' || typeof p.s !== 'string' || !Number.isFinite(p.x) || !Number.isFinite(p.i)) return { ok: false, code: 'preview_invalid' };
  if (p.o !== owner || p.b !== bundleSha256) return { ok: false, code: 'preview_invalid' }; // another owner/session, or a different backup bundle
  if (p.i > now + 60_000) return { ok: false, code: 'preview_invalid' }; // issued in the future: not something this server issued
  if (p.x <= now) return { ok: false, code: 'preview_expired' };
  return { ok: true, snap: p.s, previewId: p.id };
}
