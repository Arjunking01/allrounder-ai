// Google Sheets connector (server-side only). Service-account JWT auth implemented with node:crypto: NO new dependency, no googleapis SDK.
// Credentials come ONLY from environment variables and never appear in responses, logs, errors or the browser bundle.
//   GOOGLE_SHEETS_CLIENT_EMAIL   service-account e-mail
//   GOOGLE_SHEETS_PRIVATE_KEY    PEM private key (literal "\n" sequences are accepted)
//   GOOGLE_SHEETS_ALLOWED        comma list: <spreadsheetId>  or  <spreadsheetId>:<Tab1>|<Tab2>   (only these can ever be touched)
//   GOOGLE_SHEETS_ALLOW_WRITE    "true" enables sheets.write_range (default: read-only)
import { createSign, createHash } from 'node:crypto';
import { redactSecrets } from '../../src/lib/agents/guardian.js';
import { validateWriteValues } from '../../src/lib/agents/local-agents.js';

export const SHEETS_LIMITS = Object.freeze({ readCells: 5000, writeCells: 500, timeoutMs: 15000, allowed: 10 });
const ID_RX = /^[A-Za-z0-9_-]{20,100}$/;
const A1_RX = /^(?:(?:'([^'!\\]{1,100})'|([A-Za-z0-9_]{1,100}))!)?([A-Z]{1,3})([1-9][0-9]{0,6})(?::([A-Z]{1,3})([1-9][0-9]{0,6}))?$/;
const SCOPE_RO = 'https://www.googleapis.com/auth/spreadsheets.readonly', SCOPE_RW = 'https://www.googleapis.com/auth/spreadsheets';
const colNum = s => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const err = (code, message, status = 400) => Object.assign(new Error(message), { code, status });

export function sheetsConfig(env = process.env) {
  const problems = []; const email = String(env.GOOGLE_SHEETS_CLIENT_EMAIL || ''); const key = String(env.GOOGLE_SHEETS_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  if (!/^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/.test(email)) problems.push('GOOGLE_SHEETS_CLIENT_EMAIL missing or not a service-account e-mail');
  if (!/-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]+-----END (?:RSA )?PRIVATE KEY-----/.test(key)) problems.push('GOOGLE_SHEETS_PRIVATE_KEY missing or not a PEM private key');
  const allowed = [];
  for (const part of String(env.GOOGLE_SHEETS_ALLOWED || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const [id, tabs] = part.split(':'); if (!ID_RX.test(id)) { problems.push('GOOGLE_SHEETS_ALLOWED contains an invalid spreadsheet id'); continue; }
    allowed.push({ id, tabs: tabs ? tabs.split('|').map(t => t.trim()).filter(Boolean) : [] });
  }
  if (!allowed.length) problems.push('GOOGLE_SHEETS_ALLOWED is empty (no spreadsheet is permitted)'); if (allowed.length > SHEETS_LIMITS.allowed) problems.push('too many allowed spreadsheets');
  return { configured: problems.length === 0, writeEnabled: problems.length === 0 && String(env.GOOGLE_SHEETS_ALLOW_WRITE).toLowerCase() === 'true', allowed, problems, email, key };
}
/** Public, secret-free status. Never includes the key, e-mail local part, spreadsheet ids or titles. */
export const publicSheetsStatus = (env = process.env) => { const c = sheetsConfig(env); return { configured: c.configured, writeEnabled: c.writeEnabled, allowedSpreadsheets: c.allowed.length, tabRestricted: c.allowed.filter(a => a.tabs.length).length, problems: c.problems, scopes: c.writeEnabled ? ['spreadsheets'] : ['spreadsheets.readonly'], note: 'Configured means settings are present and well-formed; run the connection test (probe) to verify access.' }; };

export function parseRange(range) {
  const m = A1_RX.exec(String(range || '')); if (!m) return null;
  const [, q, u, c1, r1, c2, r2] = m; const tab = q ?? u ?? null; const rows = (r2 ? Number(r2) : Number(r1)) - Number(r1) + 1, cols = (c2 ? colNum(c2) : colNum(c1)) - colNum(c1) + 1;
  if (rows < 1 || cols < 1) return null; return { tab, rows, cols, cells: rows * cols };
}
export function validateSheetsArgs(toolId, args, env = process.env) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : null; if (!a) return { error: 'invalid_arguments' };
  const allowedKeys = toolId === 'sheets.write_range' ? ['spreadsheetId', 'range', 'values', 'overwrite'] : ['spreadsheetId', 'range'];
  if (Object.keys(a).some(k => !allowedKeys.includes(k))) return { error: 'unknown_argument' };
  if (typeof a.spreadsheetId !== 'string' || !ID_RX.test(a.spreadsheetId)) return { error: 'invalid_spreadsheet_id' };
  const cfg = sheetsConfig(env); const sheet = cfg.allowed.find(s => s.id === a.spreadsheetId); if (!sheet) return { error: 'spreadsheet_not_allowed' };
  const r = parseRange(a.range); if (!r) return { error: 'invalid_range' };
  if (sheet.tabs.length && (!r.tab || !sheet.tabs.includes(r.tab))) return { error: 'tab_not_allowed' };
  if (toolId === 'sheets.read_range') return r.cells > SHEETS_LIMITS.readCells ? { error: 'range_too_large' } : { value: { spreadsheetId: a.spreadsheetId, range: a.range } };
  if (a.overwrite !== undefined && typeof a.overwrite !== 'boolean') return { error: 'invalid_overwrite' };
  const w = validateWriteValues(a.values); if (w.error) return { error: `invalid_values: ${w.error}` };
  if (w.value.length !== r.rows || w.value[0].length !== r.cols) return { error: 'values_shape_must_match_range' };
  return { value: { spreadsheetId: a.spreadsheetId, range: a.range, values: w.value, overwrite: a.overwrite === true } };
}

const b64u = b => Buffer.from(b).toString('base64url'); const tokenCache = new Map();
async function accessToken(cfg, scope, f, signal) {
  const hit = tokenCache.get(scope); if (hit && hit.exp > Date.now() + 60000) return hit.token;
  const iat = Math.floor(Date.now() / 1000); const claim = { iss: cfg.email, scope, aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3000 };
  const unsigned = `${b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64u(JSON.stringify(claim))}`;
  let sig; try { sig = createSign('RSA-SHA256').update(unsigned).sign(cfg.key); } catch { throw err('sheets_bad_credentials', 'The configured Google private key could not be used.', 503); }
  const r = await f('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64u(sig)}` }), signal });
  const j = await r.json().catch(() => ({})); if (!r.ok || !j.access_token) throw err('sheets_auth_failed', 'Google rejected the service-account credentials.', 503);
  tokenCache.set(scope, { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3000) * 1000 }); return j.access_token;
}
export const clearTokenCache = () => tokenCache.clear();
async function api(cfg, scope, f, url, init, signal) {
  const token = await accessToken(cfg, scope, f, signal);
  const to = AbortSignal.timeout(SHEETS_LIMITS.timeoutMs); const s = signal && AbortSignal.any ? AbortSignal.any([signal, to]) : to;
  let r; try { r = await f(url, { ...init, headers: { ...(init?.headers || {}), authorization: `Bearer ${token}`, 'content-type': 'application/json' }, signal: s }); } catch (e) { throw err(signal?.aborted ? 'cancelled' : 'sheets_unreachable', signal?.aborted ? 'Cancelled.' : 'Google Sheets could not be reached.', signal?.aborted ? 499 : 502); }
  if (r.status === 401 || r.status === 403) throw err('sheets_permission_denied', 'Google denied access. Share the spreadsheet with the service-account e-mail (Editor to write, Viewer to read).', 403);
  if (r.status === 404) throw err('sheets_not_found', 'Spreadsheet or range not found.', 404); if (r.status === 429) throw err('sheets_rate_limited', 'Google Sheets rate limit reached; retry later.', 429);
  if (!r.ok) throw err('sheets_error', `Google Sheets returned HTTP ${r.status}.`, 502);
  return r.json();
}
const valuesUrl = (id, range) => `https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${encodeURIComponent(range)}`;
const norm = rows => (rows || []).map(r => r.map(c => String(c ?? '')));

export async function sheetsProbe(env = process.env, { fetch: f = globalThis.fetch, signal } = {}) {
  const cfg = sheetsConfig(env); if (!cfg.configured) return { ok: false, code: 'not_configured', problems: cfg.problems };
  try { await api(cfg, SCOPE_RO, f, `https://sheets.googleapis.com/v4/spreadsheets/${cfg.allowed[0].id}?fields=spreadsheetId`, { method: 'GET' }, signal); return { ok: true, checked: 'authentication and read access to the first allowed spreadsheet' }; }
  catch (e) { return { ok: false, code: e.code || 'sheets_error', message: redactSecrets(e.message).slice(0, 200) }; }
}
export async function readRange(rawArgs, { env = process.env, fetch: f = globalThis.fetch, signal } = {}) {
  const v = validateSheetsArgs('sheets.read_range', rawArgs, env); if (v.error) throw err(v.error, `Invalid arguments: ${v.error}`); const cfg = sheetsConfig(env);
  const j = await api(cfg, SCOPE_RO, f, `${valuesUrl(v.value.spreadsheetId, v.value.range)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`, { method: 'GET' }, signal);
  const values = norm(j.values); return { tool: 'sheets.read_range', spreadsheetId: v.value.spreadsheetId, range: v.value.range, values, rows: values.length, truncated: false, apiResponseVerified: Array.isArray(j.values) || j.values === undefined };
}

/** Parsed A1 rectangle for overlap checks. Null tab = the spreadsheet's default tab (treated as overlapping any tab: conservative). */
export function rangeBox(range) {
  const m = A1_RX.exec(String(range || '')); if (!m) return null; const [, q, u, c1, r1, c2, r2] = m;
  const a = colNum(c1), b = c2 ? colNum(c2) : a, x = Number(r1), y = r2 ? Number(r2) : x;
  return { tab: (q ?? u ?? null), c1: Math.min(a, b), c2: Math.max(a, b), r1: Math.min(x, y), r2: Math.max(x, y) };
}
export function rangesOverlap(r1, r2) {
  const a = rangeBox(r1), b = rangeBox(r2); if (!a || !b) return true; // unparseable → assume conflict
  if (a.tab && b.tab && a.tab.toLowerCase() !== b.tab.toLowerCase()) return false;
  return a.c1 <= b.c2 && b.c1 <= a.c2 && a.r1 <= b.r2 && b.r1 <= a.r2;
}
const lockPrefix = id => `sheetslock:${id}:`;
const lockKey = (id, opKey) => `${lockPrefix(id)}${opKey.slice('sheetsop:'.length)}`;
const conflicting = async (adapter, a, opKey) => (await adapter.list(lockPrefix(a.spreadsheetId), 500)).filter(l => l.value?.status === 'held' && l.value.opKey !== opKey && rangesOverlap(l.value.range, a.range));
/** Range-level lock: overlapping ranges on the same spreadsheet cannot be written concurrently; unrelated ranges are not blocked.
 *  Claim, then re-list to detect a simultaneous overlapping claimer; on any conflict this side backs off (both may back off — safe, never both write). */
async function acquireRangeLock(adapter, a, opKey) {
  if (typeof adapter.list !== 'function') throw err('storage_unavailable', 'Storage adapter cannot list locks; write refused (fail closed).', 503);
  if ((await conflicting(adapter, a, opKey)).length) throw err('range_conflict', 'Another write to an overlapping range is in progress or unresolved. Nothing was written.', 409);
  const key = lockKey(a.spreadsheetId, opKey), rec = { status: 'held', opKey, range: a.range, at: Date.now() };
  const cur = await adapter.get(key);
  const r = cur ? (cur.value?.status === 'released' ? await adapter.compareAndSet(key, cur.version, rec) : { ok: false }) : await adapter.putIfAbsent(key, rec);
  if (!r?.ok) throw err('range_conflict', 'Could not claim the range lock. Nothing was written.', 409);
  const lock = { key, version: r.version ?? (cur ? cur.version + 1 : 1), value: rec };
  if ((await conflicting(adapter, a, opKey)).length) { await releaseRangeLock(adapter, lock).catch(() => {}); throw err('range_conflict', 'A simultaneous overlapping write won the range. Nothing was written; retry later.', 409); }
  return lock;
}
async function releaseRangeLock(adapter, lock) { const cur = await adapter.get(lock.key); if (cur?.value?.status === 'held') await adapter.compareAndSet(lock.key, cur.version, { ...cur.value, status: 'released', releasedAt: Date.now() }); }
/**
 * Approved write (Phase 3.9 atomic state machine).
 * States: claimed -> writing -> verified | unverified_outcome | failed_before_write. A record found in claimed/writing/unverified_outcome/
 * requires_manual_reconciliation is NEVER retried automatically: an expired or crashed claim is not proof that Google did not apply the write.
 * Every adapter result is checked. Without an atomic adapter the write is refused (fail closed).
 */
const TERMINAL_BLOCK = new Set(['claimed', 'writing', 'unverified_outcome', 'requires_manual_reconciliation']);
const setState = async (adapter, key, rec, patch) => { const r = await adapter.compareAndSet(key, rec.version, { ...rec.value, ...patch, updatedAt: Date.now() }); if (!r?.ok) throw err('storage_conflict', 'The operation record changed concurrently; the write outcome must be reconciled manually.', 409); return { value: { ...rec.value, ...patch }, version: r.version ?? rec.version + 1 }; };
export async function writeRange(rawArgs, { env = process.env, fetch: f = globalThis.fetch, signal, adapter } = {}) {
  const cfg = sheetsConfig(env); if (!cfg.writeEnabled) throw err('sheets_write_disabled', 'Sheets writing is not enabled (set GOOGLE_SHEETS_ALLOW_WRITE=true).', 403);
  const v = validateSheetsArgs('sheets.write_range', rawArgs, env); if (v.error) throw err(v.error, `Invalid arguments: ${v.error}`); const a = v.value;
  if (!adapter || typeof adapter.putIfAbsent !== 'function' || typeof adapter.compareAndSet !== 'function' || typeof adapter.get !== 'function') throw err('storage_unavailable', 'No atomic storage adapter is available; the write was refused (fail closed). Nothing was written.', 503);
  const claimScope = adapter.sharedAcrossInstances === true ? 'global' : adapter.sharedAcrossInstances === 'same-host' || adapter.sharedAcrossInstances === 'same-host-only' ? 'same-host' : 'process';
  if (String(env.GOOGLE_SHEETS_REQUIRE_SHARED_STORE || '').toLowerCase() === 'true' && claimScope !== 'global') throw err('shared_store_required', 'Writes require a shared storage adapter (GOOGLE_SHEETS_REQUIRE_SHARED_STORE=true). Nothing was written.', 503);
  const opKey = `sheetsop:${createHash('sha256').update(JSON.stringify([a.spreadsheetId, a.range, a.values, Boolean(a.overwrite)])).digest('hex').slice(0, 40)}`;
  const prev = await adapter.get(opKey);
  if (prev) {
    const st = prev.value?.status;
    if (st === 'verified') throw err('duplicate_write', 'This exact write was already applied and verified; it was not repeated.', 409);
    if (TERMINAL_BLOCK.has(st)) throw err('write_outcome_unknown', `A previous identical write is in state "${st}". It was NOT repeated; check the sheet and reconcile manually before retrying.`, 409);
    if (st !== 'failed_before_write') throw err('write_state_invalid', 'Unrecognised operation state; refusing to write.', 409);
  }
  // 1. Atomic claim BEFORE any external call.
  const claim = { at: Date.now(), status: 'claimed', spreadsheetId: a.spreadsheetId, range: a.range, values: a.values, overwrite: Boolean(a.overwrite), claimScope };
  let rec;
  if (prev) { const r = await adapter.compareAndSet(opKey, prev.version, claim); if (!r?.ok) throw err('duplicate_write_in_progress', 'Another identical write claimed this operation first. Nothing was written.', 409); rec = { value: claim, version: r.version ?? prev.version + 1 }; }
  else { const r = await adapter.putIfAbsent(opKey, claim); if (!r?.ok) throw err('duplicate_write_in_progress', 'Another identical write claimed this operation first. Nothing was written.', 409); rec = { value: claim, version: r.version ?? 1 }; }
  // 1b. Range-level lock (overlapping ranges only). Failure proves nothing was sent to Google.
  let lock;
  try { lock = await acquireRangeLock(adapter, a, opKey); } catch (e) { try { await setState(adapter, opKey, rec, { status: 'failed_before_write', error: String(e.code || 'lock_failed') }); } catch { /* stays claimed: blocks retry */ } throw e; }
  // 2. Pre-write checks. A failure here proves nothing was sent to Google, so the claim is released as failed_before_write.
  let before;
  try {
    before = norm((await api(cfg, SCOPE_RW, f, `${valuesUrl(a.spreadsheetId, a.range)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`, { method: 'GET' }, signal)).values);
    const nonEmpty0 = before.flat().some(c => c !== ''); if (nonEmpty0 && !a.overwrite) throw err('range_not_empty', 'The target range already contains data. Nothing was written. Approve again with overwrite enabled to replace it.', 409);
    if (signal?.aborted) throw err('cancelled', 'Cancelled before writing.', 499);
  } catch (e) { let released = false; try { await setState(adapter, opKey, rec, { status: 'failed_before_write', error: String(e.code || 'error') }); released = true; } catch { /* record stays "claimed": blocks retries (fail closed) */ } if (released) await releaseRangeLock(adapter, lock).catch(() => {}); throw e; }
  const nonEmpty = before.flat().some(c => c !== '');
  rec = await setState(adapter, opKey, rec, { status: 'writing', beforeImage: before.slice(0, 50) });
  // 3. External write. From here an error means the outcome is UNKNOWN.
  let put;
  try { put = await api(cfg, SCOPE_RW, f, `${valuesUrl(a.spreadsheetId, a.range)}?valueInputOption=RAW`, { method: 'PUT', body: JSON.stringify({ range: a.range, majorDimension: 'ROWS', values: a.values }) }, signal); }
  catch (e) { try { await setState(adapter, opKey, rec, { status: 'unverified_outcome', error: String(e.code || 'put_failed') }); } catch { /* remains "writing": still blocks retries */ } throw err('write_outcome_unknown', 'The write request failed or timed out after it may have been applied. It was NOT retried. Inspect the sheet and reconcile manually.', 502); }
  // 4. Read back and compare.
  let verified = false, readBackError = null;
  try { const back = norm((await api(cfg, SCOPE_RW, f, `${valuesUrl(a.spreadsheetId, a.range)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`, { method: 'GET' }, signal)).values); const want = norm(a.values); verified = want.every((r, i) => r.every((c, j) => (back[i]?.[j] ?? '') === c)); }
  catch (e) { readBackError = String(e.code || 'readback_failed'); }
  try { await setState(adapter, opKey, rec, { status: verified ? 'verified' : 'unverified_outcome', updatedCells: put.updatedCells ?? null, ...(readBackError ? { error: readBackError } : {}) }); if (verified) await releaseRangeLock(adapter, lock).catch(() => {}); } catch { /* record stays "writing": blocks retries; range lock stays held (fail closed) */ }
  return { tool: 'sheets.write_range', operationId: opKey.slice('sheetsop:'.length), spreadsheetId: a.spreadsheetId, range: a.range, updatedCells: put.updatedCells ?? null, overwroteExistingData: nonEmpty, readBackVerified: verified, operationState: verified ? 'verified' : 'unverified_outcome', claimScope, beforeImageStored: true, message: verified ? 'Write applied and confirmed by reading the range back from Google Sheets.' : readBackError ? 'Google accepted the write, but the read-back could not be completed. Do not assume success; reconcile manually. The write will not be retried automatically.' : 'Google accepted the write, but the read-back did NOT match. Do not assume success; reconcile manually.' };
}

/**
 * Evidence-based reconciliation of an unresolved write (claimed / writing / unverified_outcome / requires_manual_reconciliation).
 * Reads the range: matches the intended values → verified (reconciled); equals the stored before-image → failed_before_write (safe to retry);
 * anything else → requires_manual_reconciliation and the range lock STAYS held. Never writes to Google.
 */
export async function reconcileOperation(operationId, { env = process.env, fetch: f = globalThis.fetch, signal, adapter } = {}) {
  if (!/^[0-9a-f]{40}$/.test(String(operationId))) throw err('invalid_operation_id', 'Invalid operation identifier.', 400);
  if (!adapter?.get || !adapter.compareAndSet) throw err('storage_unavailable', 'No atomic storage adapter available.', 503);
  const cfg = sheetsConfig(env), opKey = `sheetsop:${operationId}`;
  const rec = await adapter.get(opKey); if (!rec) throw err('operation_not_found', 'No record of this operation.', 404);
  if (!TERMINAL_BLOCK.has(rec.value.status)) throw err('not_pending', `Operation is "${rec.value.status}"; nothing to reconcile.`, 409);
  const { spreadsheetId, range, values: intended } = rec.value;
  if (!Array.isArray(intended)) throw err('record_incomplete', 'The stored record has no intended values; reconcile manually.', 409);
  const v = validateSheetsArgs('sheets.read_range', { spreadsheetId, range }, env); if (v.error) throw err(v.error, `Stored operation no longer permitted: ${v.error}`, 403); // allowlist still applies
  const cur = norm((await api(cfg, SCOPE_RO, f, `${valuesUrl(spreadsheetId, range)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`, { method: 'GET' }, signal)).values);
  const eq = (x, y) => { const n = Math.max(x.length, y.length); for (let i = 0; i < n; i++) { const m = Math.max(x[i]?.length ?? 0, y[i]?.length ?? 0); for (let j = 0; j < m; j++) if ((x[i]?.[j] ?? '') !== (y[i]?.[j] ?? '')) return false; } return true; };
  const want = norm(intended), before = rec.value.beforeImage;
  let status, outcome;
  if (eq(cur, want)) { status = 'verified'; outcome = 'applied'; }
  else if (Array.isArray(before) && before.length < 50 && eq(cur, before)) { status = 'failed_before_write'; outcome = 'not_applied'; }
  else { status = 'requires_manual_reconciliation'; outcome = 'unknown'; }
  const r = await adapter.compareAndSet(opKey, rec.version, { ...rec.value, status, reconciledAt: Date.now(), reconcileOutcome: outcome });
  if (!r?.ok) throw err('storage_conflict', 'The operation record changed during reconciliation; retry.', 409);
  if (status !== 'requires_manual_reconciliation') { const k = lockKey(spreadsheetId, opKey), lk = await adapter.get(k); if (lk?.value?.status === 'held') await adapter.compareAndSet(k, lk.version, { ...lk.value, status: 'released', releasedAt: Date.now() }); }
  return { operationId, operationState: status, outcome, retryRequiresNewApproval: outcome === 'not_applied', message: outcome === 'applied' ? 'The range matches the stored intended values; marked verified.' : outcome === 'not_applied' ? 'The range equals its before-image; the write did not land. A retry needs a NEW explicit approval.' : 'The range matches neither the intended values nor the before-image. Resolve manually; the range stays locked.' };
}
/** Convenience for callers that only know the original arguments: derives the operation id; intended values always come from the STORED record. */
export async function reconcileWrite(rawArgs, opts = {}) {
  const v = validateSheetsArgs('sheets.write_range', rawArgs, opts.env || process.env); if (v.error) throw err(v.error, `Invalid arguments: ${v.error}`); const a = v.value;
  return reconcileOperation(createHash('sha256').update(JSON.stringify([a.spreadsheetId, a.range, a.values, Boolean(a.overwrite)])).digest('hex').slice(0, 40), opts);
}
