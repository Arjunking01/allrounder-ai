// Phase 4.2e — provider-independent byte backend for ArtifactStore.
//
// RESPONSIBILITIES (do not blur):  Turso/KV = metadata, ownership, checksums, state.  Object storage = bytes only.  Local filesystem = explicit local-only mode.
// A "provider" is any object store that satisfies the small contract below. NO real provider adapter ships in this build (evidence-gated: see docs/PHASE-4.2E-OBJECT-STORAGE-RESEARCH.md);
// the contract suite in test/artifact-contract.js is what a future Vercel Blob / R2 / Supabase adapter must pass. Setting ARTIFACT_BACKEND=object without an adapter FAILS CLOSED.
//
// PROVIDER CONTRACT  (all async; keys are opaque strings made by this module; providers must never log or echo credentials)
//   kind: string                       globallyDurable: boolean (provider's own declaration)     verifiedLive: boolean (true only after an owner-run live test)
//   put(key, buf, { contentType, sha256 }) -> { size }           stores exactly these bytes under `key`
//   get(key)  -> Buffer | null         null = object does not exist
//   head(key) -> { size } | null
//   delete(key) -> boolean             MUST be idempotent: deleting a missing object is success
//   list(prefix, { cursor }) -> [{ key, size }]                    LEGACY: an array means the COMPLETE listing of the prefix (provider must not paginate silently)
//                              | { items: [{ key, size }], cursor }    PAGED: `cursor` is an opaque string for the next page; null/undefined = the last page. Used only by reconcile().
//                                                                      ObjectBackend.listAll() follows cursors to the end and REFUSES (object_list_incomplete) a stalled/repeating cursor or a page cap instead of truncating.
// Provider errors must carry `.code` in OBJECT_FAILURE_CLASSES. Anything else is treated as object_unavailable.
import { createHash } from 'node:crypto';

export const OBJECT_FAILURE_CLASSES = ['object_quota_exhausted', 'object_rate_limited', 'object_timeout', 'object_unavailable', 'object_auth_failed', 'object_too_large'];
const UNCERTAIN_WRITE = new Set(['object_timeout', 'object_unavailable']);      // the write may or may not have been applied
const TRANSIENT_READ = new Set(['object_timeout', 'object_unavailable', 'object_rate_limited']);
const STATUS = { object_quota_exhausted: 503, object_rate_limited: 429, object_timeout: 504, object_unavailable: 503, object_auth_failed: 503, object_too_large: 413 };
export const ALLOWED_CONTENT_TYPES = ['application/zip', 'application/octet-stream', 'application/json', 'application/pdf', 'text/plain', 'text/markdown', 'text/csv'];
export const sha256Hex = b => createHash('sha256').update(b).digest('hex');
const err = (code, message, status) => Object.assign(new Error(message), { code, status: status ?? STATUS[code] ?? 500 });

/** Never let provider text (which could echo URLs/tokens) reach users or logs. */
function classify(x) {
  const code = OBJECT_FAILURE_CLASSES.includes(x?.code) ? x.code : 'object_unavailable';
  return err(code, ({ object_quota_exhausted: 'Object storage quota is exhausted.', object_rate_limited: 'Object storage rate limit reached; this is not a quota exhaustion.', object_timeout: 'Object storage did not answer in time.', object_unavailable: 'Object storage is unavailable.', object_auth_failed: 'Object storage rejected the server credentials.', object_too_large: 'Object exceeds the provider size limit.' })[code]);
}

const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const checkId = v => { if (typeof v !== 'string' || !KEY_ID.test(v)) throw err('invalid_object_key', 'Invalid mission or artifact id for an object key.', 400); };

export class ObjectBackend {
  constructor(provider, { timeoutMs = 15000, readRetries = 2, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    for (const m of ['put', 'get', 'head', 'delete', 'list']) if (typeof provider?.[m] !== 'function') throw err('artifact_backend_invalid', `Object provider must implement ${m}().`, 500);
    this.p = provider; this.timeoutMs = timeoutMs; this.readRetries = readRetries; this.sleep = sleep;
  }
  get kind() { return this.p.kind || 'object-storage'; }
  get globallyDurable() { return this.p.globallyDurable === true; }
  get verifiedLive() { return this.p.verifiedLive === true; }
  /** Opaque, owner-scoped key: hash(owner)/missionId/blobId. No user-supplied name, no raw owner id. */
  keyFor(owner, missionId, blobId) { checkId(missionId); checkId(blobId); return `${sha256Hex(String(owner)).slice(0, 32)}/${missionId}/${blobId}`; }
  prefixFor(owner, missionId) { checkId(missionId); return `${sha256Hex(String(owner)).slice(0, 32)}/${missionId}/`; }
  async #call(fn) {
    let timer; const t = new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'object_timeout' })), this.timeoutMs); });
    try { return await Promise.race([fn(), t]); } catch (x) { throw classify(x); } finally { clearTimeout(timer); }
  }
  /** Reads are idempotent: bounded retry on transient classes only. Never for quota/auth/too-large. */
  async #read(fn) { let last; for (let i = 0; i <= this.readRetries; i++) { try { return await this.#call(fn); } catch (x) { last = x; if (!TRANSIENT_READ.has(x.code) || i === this.readRetries) throw x; await this.sleep(Math.min(200 * 2 ** i, 2000)); } } throw last; }
  /** Writes are NEVER retried here: a timeout/unavailable write has an UNKNOWN outcome and is flagged outcomeUncertain for reconcile(). */
  async put(key, buf, { contentType, sha256 }) { try { return await this.#call(() => this.p.put(key, buf, { contentType, sha256 })); } catch (x) { if (UNCERTAIN_WRITE.has(x.code)) x.outcomeUncertain = true; throw x; } }
  get(key) { return this.#read(() => this.p.get(key)); }
  head(key) { return this.#read(() => this.p.head(key)); }
  async delete(key) { try { return await this.#call(() => this.p.delete(key)); } catch (x) { if (UNCERTAIN_WRITE.has(x.code)) x.outcomeUncertain = true; throw x; } }
  list(prefix, o) { return this.#read(() => this.p.list(prefix, o)); }
  /** Complete prefix listing (Phase 4.2g). Legacy providers (array result) are trusted to be complete as documented; paged providers are followed to the last page.
   *  All-or-nothing: any page failure, malformed page, out-of-prefix key, repeated/non-advancing cursor or cap breach throws and NO partial list is returned (so reconcile never acts on a truncated scan). */
  async listAll(prefix, { maxPages = 1000, maxObjects = 200_000 } = {}) {
    const out = new Map(); const cursors = new Set(); let cursor;
    for (let pages = 0; pages < maxPages; pages++) {
      const r = await this.list(prefix, cursor === undefined ? undefined : { cursor });
      const items = Array.isArray(r) ? r : r && Array.isArray(r.items) ? r.items : null; if (!items) throw err('object_list_incomplete', 'Object storage returned a malformed listing page; reconcile scan refused.', 502);
      for (const o of items) { if (!o || typeof o.key !== 'string' || !o.key.startsWith(prefix)) throw err('object_list_incomplete', 'Object storage returned a key outside the requested prefix; reconcile scan refused.', 502); out.set(o.key, o); if (out.size > maxObjects) throw err('object_list_incomplete', 'Object listing exceeded the object cap; refused instead of truncating.', 502); }
      if (Array.isArray(r)) return [...out.values()]; // legacy contract: complete
      const next = r.cursor; if (next === null || next === undefined) return [...out.values()];
      if (typeof next !== 'string' || next === '' || cursors.has(next) || next === cursor) throw err('object_list_incomplete', 'Object storage pagination cursor did not advance; reconcile scan refused.', 502);
      cursors.add(next); cursor = next;
    }
    throw err('object_list_incomplete', 'Object listing exceeded the page cap; refused instead of truncating.', 502);
  }
}

/** ARTIFACT_BACKEND: unset|local => local filesystem (explicitly local-only). object => requires a shipped provider adapter; none exists, so FAIL CLOSED (never silently local). */
export function artifactBackendFromEnv(env = process.env) {
  const mode = String(env.ARTIFACT_BACKEND || 'local').toLowerCase();
  if (mode === 'local') return null;
  throw err('artifact_backend_unavailable', mode === 'object' ? 'ARTIFACT_BACKEND=object is configured but this build ships no object-storage provider adapter. Artifacts were NOT stored locally as a fallback. Unset ARTIFACT_BACKEND for explicit local-only mode.' : `Unknown ARTIFACT_BACKEND "${mode.slice(0, 20)}".`, 503);
}
