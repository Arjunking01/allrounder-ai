// Safe metadata export / import (Phase 4.2). Works on ANY adapter (memory/file/upstash). Metadata only: no blobs, no secrets.
// 4.2m correction: task: records DO embed approval nonces (in their approval records); what is never exported are the separate nonce: consumption
// markers and session revocations. That gap is exactly why a task with a PENDING approval is excluded on restore (see import-domain.js) —
// restoring it would resurrect authority whose single-use consumption state and session context no longer exist.
// Safety model (Phase 4.2c, write-ahead journal + reconciliation; replaces the 4.2b "write, then journal" order):
//  1. Validate EVERYTHING first (nothing is written if validation fails). Reads only.
//  2. PLAN: record every operation (key, create|overwrite, prior value + version, SHA-256 of the intended value) in a journal (`importjournal:<owner>:<id>`, schema 2) BEFORE the first mutation.
//  3. Per record: persist state `intent` -> mutate with a conditional write (putIfAbsent / compareAndSet on the planned version) -> re-read to verify -> persist `confirmed`.
//     A crash or lost HTTP response anywhere leaves the op in `intent`; recoverImport() READS the record and decides applied / not_applied / conflict (never guesses).
//  4. Rollback is itself journaled: it takes a lease on the journal (CAS), persists `rb_intent` before each mutation, is idempotent (a record already at its prior state counts as restored) and resumable.
// Limits (documented, not hidden): the adapter contract has no multi-key transaction, so atomicity is per record; an op interrupted between mutation and confirmation whose record equals the intended value
// is treated as ours (a concurrent writer storing a byte-identical value in that window cannot be told apart); rollback needs deleteIfVersion to remove created keys (FileAdapter lacks it -> `unsupported`).
// Rollback never touches a record changed since the import and never overwrites a competing writer's data.
import { createHash, randomUUID } from 'node:crypto';
import { snapshotHash, verifyPreviewToken, issuePreviewToken } from './import-preview.js';
import { classifyRecords } from './import-domain.js';
export const EXPORT_SCHEMA = 'allrounder.metadata-export'; export const EXPORT_VERSION = 1;
const VALUE_OWNED = ['mission:', 'task:']; // owner is inside the record
const KEY_OWNED = ['notif:', 'notifdedupe:', 'grant:', 'orun:', 'skill:', 'idem:', 'mission-import:']; // owner is the 2nd key segment
const PREFIXES = [...VALUE_OWNED, ...KEY_OWNED];
const belongs = (key, value, owner) => KEY_OWNED.some(p => key.startsWith(`${p}${owner}:`)) || (VALUE_OWNED.some(p => key.startsWith(p)) && ownerOf(value) === owner);
const canon = v => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x));
export const checksumRecords = records => createHash('sha256').update(canon(records)).digest('hex');
const err = (code, message, status) => Object.assign(new Error(message), { code, ...(status ? { status } : {}) });
const hashVal = v => createHash('sha256').update(canon(v)).digest('hex');
const crashed = e => e && e.simulatedCrash === true; // test hook: a simulated process death is never caught/cleaned up
export const IMPORT_LEASE_MS = 60_000; export const EXPORT_DEFAULTS = Object.freeze({ pageSize: 500, maxRecords: 50_000, maxScanned: 250_000, maxBytes: 25 * 1024 * 1024 });
const ownerOf = v => v && typeof v === 'object' ? v.owner : undefined;

const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
/** Page through ONE prefix to the end. Fails loudly on: stalled/unordered paging, conflicting duplicates, unseen records after the last page, size limits. Never truncates. */
async function listAllPages(adapter, prefix, { pageSize, scan, maxScanned }) {
  const size = Math.max(1, Math.min(pageSize, Number(adapter.maxListLimit) || pageSize)); const seen = new Map(); const out = []; let after = ''; let pages = 0; let duplicates = 0;
  for (;;) {
    const page = await adapter.list(prefix, size, { after }); pages++;
    if (!Array.isArray(page)) throw err('export_bad_page', 'Adapter returned a malformed page.');
    let fresh = 0; let prev = null;
    for (const r of page) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(prefix)) throw err('export_bad_page', 'Adapter returned a record outside the requested prefix.');
      if (prev !== null && r.key <= prev) throw err('export_unordered', 'Adapter returned an unordered page.'); prev = r.key;
      const old = seen.get(r.key);
      if (old) { if (old.version === r.version && canon(old.value) === canon(r.value)) { duplicates++; continue; } throw err('export_inconsistent', `Record changed or conflicted while paging (${r.key.slice(0, 60)}). Export again.`); }
      if (r.key <= after) throw err('export_unordered', 'Adapter returned a new record at or before the cursor.');
      seen.set(r.key, r); out.push(r); fresh++; if (++scan.n > maxScanned) throw err('export_too_large', `More than ${maxScanned} records scanned; export refused (not truncated).`);
    }
    if (page.length < size) break;
    if (!fresh) throw err('export_pagination_stalled', 'Pagination made no progress; export refused.');
    after = page[page.length - 1].key;
  }
  const last = out.length ? out[out.length - 1].key : '';
  const probe = await adapter.list(prefix, 1, { after: last }); // terminal probe: nothing may exist beyond the last page
  if (!Array.isArray(probe) || probe.some(r => r.key !== last || !seen.has(r.key))) throw err('export_incomplete', 'Records exist beyond the last page (or the adapter ignored the cursor); export refused (not truncated).'); // only an inclusive-cursor re-send of the last record is tolerated
  if (typeof adapter.count === 'function') { const n = await adapter.count(prefix); if (n !== out.length) throw err('export_incomplete', `Independent count (${n}) does not match the records retrieved (${out.length}) for a prefix; a page may have been dropped or the data changed during export. Export refused (not truncated); export again.`); }
  return { records: out, pages: pages + 1, duplicates, independentlyCounted: typeof adapter.count === 'function' };
}
export async function exportMetadata(adapter, owner, opts = {}) {
  if (!owner) throw err('owner_required', 'owner required');
  const { now = Date.now(), limitPerPrefix } = opts; const pageSize = opts.pageSize ?? limitPerPrefix ?? EXPORT_DEFAULTS.pageSize; const maxRecords = opts.maxRecords ?? EXPORT_DEFAULTS.maxRecords; const maxScanned = opts.maxScanned ?? EXPORT_DEFAULTS.maxScanned; const maxBytes = opts.maxBytes ?? EXPORT_DEFAULTS.maxBytes;
  const records = []; const scan = { n: 0 }; const perPrefix = {}; let pages = 0; let duplicates = 0; let bytes = 0; let countVerified = true;
  for (const p of PREFIXES) {
    const r = await listAllPages(adapter, p, { pageSize, scan, maxScanned }); pages += r.pages; duplicates += r.duplicates; perPrefix[p] = 0; if (!r.independentlyCounted) countVerified = false;
    for (const x of r.records) if (belongs(x.key, x.value, owner)) { records.push({ key: x.key, value: x.value, version: x.version }); perPrefix[p]++; bytes += JSON.stringify(x).length; if (records.length > maxRecords) throw err('export_too_large', `More than ${maxRecords} records; export refused (not truncated). Raise maxRecords deliberately.`); if (bytes > maxBytes) throw err('export_too_large', `Export larger than ${maxBytes} bytes; refused (not truncated).`); }
  }
  records.sort(byKey);
  const keys = new Set(records.map(r => r.key)); if (keys.size !== records.length) throw err('export_inconsistent', 'Duplicate keys in assembled export.');
  const sha256 = checksumRecords(records); if (checksumRecords(JSON.parse(JSON.stringify(records))) !== sha256) throw err('export_checksum_mismatch', 'Assembled export failed checksum verification.');
  return { schema: EXPORT_SCHEMA, schemaVersion: EXPORT_VERSION, exportedAt: new Date(now).toISOString(), owner, sourceAdapter: adapter.kind, count: records.length, sha256, completeness: { complete: true, truncated: false, pages, pageSize, scannedRecords: scan.n, duplicatesDropped: duplicates, perPrefix, checksumVerified: true, independentCountVerified: countVerified }, records };
}
/** Validate only (no writes). Returns { ok, problems[], conflicts[], conflictDetails[{key,version,hash}], excluded[{key,reason}], importable[] }.
 *  Phase 4.2l: conflictDetails is the exact snapshot (version + canonical value hash) of every conflicting record as read NOW; privileged record types get domain validation (import-domain.js). */
export async function validateImport(adapter, owner, bundle, { now = Date.now() } = {}) {
  const problems = []; const conflicts = []; const conflictDetails = []; let excluded = [];
  if (!bundle || bundle.schema !== EXPORT_SCHEMA) problems.push('unknown_schema');
  else if (bundle.schemaVersion !== EXPORT_VERSION) problems.push('unsupported_schema_version');
  else if (!Array.isArray(bundle.records)) problems.push('records_missing');
  else if (bundle.records.length > EXPORT_DEFAULTS.maxRecords) problems.push('too_many_records'); // Phase 4.2k: same cap as export; bounds sequential reads/writes per request
  else {
    if (bundle.owner !== owner) problems.push('owner_mismatch');
    if (checksumRecords(bundle.records) !== bundle.sha256) problems.push('checksum_mismatch');
    if (bundle.count !== bundle.records.length) problems.push('count_mismatch');
    const seen = new Set(); let shapeOk = true;
    for (const r of bundle.records) {
      if (!r || typeof r.key !== 'string' || !PREFIXES.some(p => r.key.startsWith(p)) || r.key.length > 300) { problems.push('bad_key'); shapeOk = false; continue; }
      if (seen.has(r.key)) problems.push('duplicate_key_in_bundle'); seen.add(r.key);
      if (!belongs(r.key, r.value, owner)) { problems.push('record_ownership_mismatch'); shapeOk = false; }
    }
    if (shapeOk && !problems.length) { const c = classifyRecords(bundle.records, owner, now); problems.push(...c.problems); excluded = c.excluded; }
  }
  const ex = new Set(excluded.map(x => x.key)); const importable = Array.isArray(bundle?.records) && !problems.length ? bundle.records.filter(r => !ex.has(r.key)) : [];
  if (!problems.length) for (const r of importable) { const cur = await adapter.get(r.key); if (cur && canon(cur.value) !== canon(r.value)) { conflicts.push(r.key); conflictDetails.push({ key: r.key, version: cur.version, hash: hashVal(cur.value) }); } }
  return { ok: problems.length === 0, problems: [...new Set(problems)], conflicts, conflictDetails, excluded, importable };
}

/** Read-only preview with a server-issued binding. Nothing is written. previewToken is null when no secret is configured (overwrite approval is then impossible). */
export async function previewImport(adapter, owner, bundle, { secret = null, now = Date.now(), ttlMs } = {}) {
  const v = await validateImport(adapter, owner, bundle, { now }); const kinds = {}; for (const k of v.conflicts) { const p = k.split(':')[0]; kinds[p] = (kinds[p] || 0) + 1; }
  const bind = v.ok ? issuePreviewToken({ owner, bundleSha256: bundle.sha256, snap: snapshotHash(v.conflictDetails, v.excluded.map(x => x.key)), conflictCount: v.conflicts.length, secret, now, ...(ttlMs ? { ttlMs } : {}) }) : null;
  return { ok: v.ok, problems: v.problems, conflicts: v.conflicts, conflictKinds: kinds, excluded: v.excluded, wouldWrite: v.ok ? v.importable.length : 0, status: v.ok ? (v.conflicts.length ? 'conflicts_need_approval' : 'dry_run_ok') : 'rejected', previewToken: bind ? bind.token : null, previewId: bind ? bind.previewId : null, previewExpiresAt: bind ? bind.expiresAt : null, overwriteApprovalAvailable: !!bind };
}

// ---------------------------------------------------------------- journaled import (write-ahead intent + reconciliation)
const at = async (hooks, point, info) => { if (hooks.at) await hooks.at(point, info); };
const clockOf = hooks => hooks.now || Date.now;
/** Read the record and decide what really happened to an interrupted/uncertain operation. Pure read; never mutates. */
async function reconcileOp(adapter, op) {
  const cur = await adapter.get(op.key);
  if (op.kind === 'create') { if (!cur) return { outcome: 'not_applied' }; return hashVal(cur.value) === op.newHash ? { outcome: 'applied', version: cur.version } : { outcome: 'conflict' }; }
  if (cur && hashVal(cur.value) === op.newHash) return { outcome: 'applied', version: cur.version };
  if (cur && cur.version === op.priorVersion && hashVal(cur.value) === op.priorHash) return { outcome: 'not_applied' };
  return { outcome: 'conflict' };
}
/** Journal handle: every save is a CAS on the journal record, so two writers (or a duplicate rollback) cannot both proceed. */
function journalHandle(adapter, jk, value, version, hooks) {
  const h = { value, version, async save() { const w = await adapter.compareAndSet(jk, h.version, h.value); if (!w.ok) throw err('journal_conflict', 'Import journal changed concurrently.', 409); h.version = w.version; } }; return h;
}
function normalizeOps(jv) { // schema-1 journals (created/overwritten lists) are read through the same protocol
  if (Array.isArray(jv.ops)) return jv.ops;
  return [...(jv.created || []).map(c => ({ key: c.key, kind: 'create', state: 'confirmed', version: c.version, newHash: null })), ...(jv.overwritten || []).map(o => ({ key: o.key, kind: 'overwrite', state: 'confirmed', prior: o.prior, priorHash: hashVal(o.prior), priorVersion: null, version: o.versionAfter, newHash: null }))];
}
const summarize = ops => ({ written: ops.filter(o => o.kind === 'create' && o.state === 'confirmed').map(o => o.key), overwritten: ops.filter(o => o.kind === 'overwrite' && o.state === 'confirmed').map(o => o.key), skipped: ops.filter(o => o.state === 'skipped_identical').map(o => o.key) });
/** Import. Existing DIFFERENT records are never overwritten unless approveOverwrite === true AND a valid server-issued preview binding (previewToken, signed with previewSecret) is supplied
 *  for the exact bundle, owner and record snapshot the user was shown (Phase 4.2l). Identical records are skipped (idempotent re-run). expectedConflicts is IGNORED (a client list proves nothing). */
export async function importMetadata(adapter, owner, bundle, { approveOverwrite = false, previewToken = null, previewSecret = null, dryRun = false, now = Date.now(), hooks = {}, leaseMs = IMPORT_LEASE_MS } = {}) {
  const clock = clockOf(hooks);
  const v = await validateImport(adapter, owner, bundle, { now: clock() });
  const base = { problems: v.problems, conflicts: v.conflicts, excluded: v.excluded, written: [], skipped: [], overwritten: [], journalId: null };
  if (!v.ok) return { ...base, status: 'rejected' };
  const approving = approveOverwrite === true && !dryRun; let approvedSnap = null;
  if (approving) { // fail closed: EVERY overwrite approval needs a valid binding, even when no conflict is currently visible
    const t = verifyPreviewToken(previewToken, { owner, bundleSha256: bundle.sha256, secret: previewSecret, now: clock() });
    if (!t.ok) return { ...base, status: 'rejected', problems: [t.code] };
    approvedSnap = t.snap;
    if (snapshotHash(v.conflictDetails, v.excluded.map(x => x.key)) !== approvedSnap) return { ...base, status: 'preview_stale', problems: ['preview_stale'] };
  }
  if (v.conflicts.length && !approveOverwrite) return { ...base, status: 'conflicts_need_approval' };
  if (dryRun) return { ...base, status: 'dry_run_ok' };
  await at(hooks, 'before_journal', {});
  const ops = []; const records = v.importable; // excluded (non-restorable) records are never planned
  for (const r of records) {
    const cur = await adapter.get(r.key); const newHash = hashVal(r.value);
    if (cur && hashVal(cur.value) === newHash) ops.push({ key: r.key, kind: 'skip', state: 'skipped_identical', newHash });
    else if (!cur) ops.push({ key: r.key, kind: 'create', state: 'planned', newHash });
    else ops.push({ key: r.key, kind: 'overwrite', state: 'planned', newHash, prior: cur.value, priorHash: hashVal(cur.value), priorVersion: cur.version });
  }
  // Re-verify against the PLAN (reads taken after validation): a record changed in the window between validation and planning must not be overwritten without approval, nor under a stale approval.
  const planned = ops.filter(o => o.kind === 'overwrite');
  if (!approveOverwrite && planned.length) return { ...base, conflicts: planned.map(o => o.key), status: 'conflicts_need_approval' };
  if (approving && snapshotHash(planned.map(o => ({ key: o.key, version: o.priorVersion, hash: o.priorHash })), v.excluded.map(x => x.key)) !== approvedSnap) return { ...base, status: 'preview_stale', problems: ['preview_stale'] };
  base.skipped.push(...ops.filter(o => o.kind === 'skip').map(o => o.key));
  const journalId = `${bundle.sha256.slice(0, 12)}-${randomUUID().slice(0, 8)}`; const jk = `importjournal:${owner}:${journalId}`;
  const journal = { schema: 2, status: 'applying', startedAt: now, bundleSha256: bundle.sha256, lease: { token: randomUUID(), until: clock() + leaseMs }, ops, rollback: null };
  const w0 = await adapter.putIfAbsent(jk, journal); if (!w0.ok) return { ...base, status: 'rejected', problems: ['journal_exists'] };
  const J = journalHandle(adapter, jk, journal, w0.version, hooks); const byKeyRec = new Map(records.map(r => [r.key, r.value]));
  base.journalId = journalId;
  try {
    for (const op of ops) {
      if (op.kind === 'skip') continue;
      const value = byKeyRec.get(op.key);
      op.state = 'intent'; journal.lease.until = clock() + leaseMs; await at(hooks, 'before_intent_persist', { op }); await J.save(); await at(hooks, 'after_intent_persist', { op });
      await at(hooks, 'before_mutation', { op });
      let w; let thrown = null;
      try { w = op.kind === 'create' ? await adapter.putIfAbsent(op.key, value) : await adapter.compareAndSet(op.key, op.priorVersion, value); }
      catch (e) { if (crashed(e)) throw e; thrown = e; }
      await at(hooks, 'after_mutation', { op });
      if (thrown) { // outcome UNKNOWN (e.g. HTTP response lost after a commit): read the record to learn the truth instead of guessing
        const rc = await reconcileOp(adapter, op); // if this read also fails the op stays `intent` and recoverImport() settles it later
        if (rc.outcome === 'applied') { op.version = rc.version; op.recovered = true; }
        else { op.state = rc.outcome === 'not_applied' ? 'planned' : 'conflict'; throw thrown; }
      } else if (!w.ok) { // lost the race: re-read, skip ONLY if the competing value is identical; never overwrite the competitor
        const cur = await adapter.get(op.key);
        if (cur && hashVal(cur.value) === op.newHash) { op.state = 'skipped_identical'; op.competing = true; base.skipped.push(op.key); await J.save(); continue; }
        op.state = 'conflict'; op.competingVersion = cur ? cur.version : null; throw err('conflict', `Concurrent change on ${op.key.slice(0, 80)}; the other writer's data was preserved.`);
      }
      const chk = await adapter.get(op.key);
      if (!chk || hashVal(chk.value) !== op.newHash) { op.state = 'conflict'; throw err('conflict', `Record ${op.key.slice(0, 80)} changed right after the import wrote it; it was left as is.`); }
      op.version = chk.version; op.state = 'confirmed'; await J.save(); await at(hooks, 'after_confirm', { op });
      (op.kind === 'create' ? base.written : base.overwritten).push(op.key);
    }
    journal.status = 'complete'; journal.lease = null; await J.save();
  } catch (e) {
    if (crashed(e)) throw e;
    journal.status = 'failed'; journal.error = e.code || 'error'; journal.lease = null; let journaled = true; try { await J.save(); } catch { journaled = false; }
    const s = summarize(ops); const uncertain = ops.filter(o => o.state === 'intent').map(o => o.key);
    return { ...base, written: s.written, overwritten: s.overwritten, skipped: s.skipped, uncertain, status: 'partial_failure', problems: [e.code || 'error'], journalId, note: `Import stopped part-way. Nothing is hidden: call rollbackImport("${journalId}") to restore the previous state, or re-run the same import (identical records are skipped).${uncertain.length ? ' Some operations have an UNKNOWN outcome; run recoverImport to settle them from the stored data.' : ''}${journaled ? '' : ' WARNING: the journal could not be updated after the failure; run recoverImport (it reads the real records) before trusting the lists above.'}` };
  }
  return { ...base, status: 'imported', journalId };
}
/** Settle an interrupted import from the REAL records (never from memory of what we meant to do). Safe to call after a restart / on a new instance. */
export async function recoverImport(adapter, owner, journalId, { hooks = {}, force = false } = {}) {
  const jk = `importjournal:${owner}:${String(journalId)}`; const j = await adapter.get(jk); if (!j) throw err('journal_not_found', 'No such import journal.', 404);
  const jv = structuredClone(j.value); if (!Array.isArray(jv.ops)) return { status: jv.status, reconciled: [], note: 'Schema-1 journal: nothing to reconcile.' };
  if (jv.status === 'complete' || jv.status === 'rolled_back') return { status: jv.status, reconciled: [] };
  if (jv.status === 'applying' && jv.lease && jv.lease.until > clockOf(hooks)() && !force) throw err('import_in_progress', 'That import is still running (lease not expired).', 409);
  const reconciled = [];
  for (const op of jv.ops) {
    if (op.state !== 'intent') continue; const rc = await reconcileOp(adapter, op); const from = op.state;
    if (rc.outcome === 'applied') { op.state = 'confirmed'; op.version = rc.version; op.recovered = true; } else if (rc.outcome === 'not_applied') op.state = 'planned'; else op.state = 'conflict';
    reconciled.push({ key: op.key, from, to: op.state, outcome: rc.outcome });
  }
  if (['applying', 'failed'].includes(jv.status)) { jv.status = 'interrupted'; jv.lease = null; }
  const w = await adapter.compareAndSet(jk, j.version, jv); if (!w.ok) throw err('journal_conflict', 'Import journal changed concurrently; recover again.', 409);
  return { status: jv.status, reconciled, pending: jv.ops.filter(o => ['planned', 'conflict'].includes(o.state)).map(o => o.key), note: 'Settled from stored data. Roll back with rollbackImport, or re-run the same import (identical records are skipped).' };
}
/** Startup/instance-restart sweep for one owner: reconcile abandoned imports, report abandoned rollbacks. Never mutates user data records. */
export async function recoverAllImports(adapter, owner, { hooks = {} } = {}) {
  const out = []; const clock = clockOf(hooks);
  for (const r of await adapter.list(`importjournal:${owner}:`, 200)) {
    const id = r.key.slice(`importjournal:${owner}:`.length); const jv = r.value;
    if (jv.status === 'applying' && (!jv.lease || jv.lease.until <= clock())) { try { out.push({ journalId: id, ...(await recoverImport(adapter, owner, id, { hooks })) }); } catch (e) { out.push({ journalId: id, error: e.code || 'error' }); } }
    else if (jv.rollback?.state === 'running' && jv.rollback.lease.until <= clock()) out.push({ journalId: id, status: 'rollback_resumable', note: 'A rollback was interrupted; call rollbackImport again to resume it.' });
  }
  return out;
}
/** Undo a journaled import. Journaled, idempotent, resumable and exclusive (lease taken by CAS on the journal). Only touches records still at the state the import left them in; anything else is reported, never clobbered. */
export async function rollbackImport(adapter, owner, journalId, { hooks = {}, leaseMs = IMPORT_LEASE_MS, now = Date.now() } = {}) {
  const jk = `importjournal:${owner}:${String(journalId)}`; const j = await adapter.get(jk); if (!j) throw err('journal_not_found', 'No such import journal.', 404);
  const clock = clockOf(hooks); const jv0 = j.value;
  if (jv0.status === 'rolled_back') return { status: 'rolled_back', alreadyRolledBack: true, ...rbSummary(jv0.rollback) };
  if (jv0.status === 'applying' && jv0.lease && jv0.lease.until > clock()) throw err('import_in_progress', 'The import is still running; roll back after it ends.', 409);
  if (jv0.rollback?.state === 'running' && jv0.rollback.lease.until > clock()) throw err('rollback_in_progress', 'Another rollback of this import is running.', 409);
  const jv = structuredClone(jv0); jv.ops = normalizeOps(jv); jv.schema = 2; const token = randomUUID();
  const prevOps = jv.rollback?.ops || {}; jv.rollback = { state: 'running', token, startedAt: now, attempts: (jv.rollback?.attempts || 0) + 1, lease: { until: clock() + leaseMs }, ops: prevOps }; if (jv.status === 'applying') { jv.status = 'interrupted'; jv.lease = null; }
  const w = await adapter.compareAndSet(jk, j.version, jv); if (!w.ok) throw err('rollback_in_progress', 'Another rollback of this import started first.', 409);
  const J = journalHandle(adapter, jk, jv, w.version, hooks); const R = jv.rollback.ops; let failure = null;
  try {
    for (const op of [...jv.ops].reverse()) {
      if (op.kind === 'skip' || op.state === 'skipped_identical' || op.state === 'planned' || op.state === 'conflict') continue; // never applied by this import (or a competitor's data): not ours to undo
      if (['restored', 'removed'].includes(R[op.key]?.state)) continue;
      if (op.state === 'intent') { const rc = await reconcileOp(adapter, op); if (rc.outcome !== 'applied') { op.state = rc.outcome === 'not_applied' ? 'planned' : 'conflict'; continue; } op.state = 'confirmed'; op.version = rc.version; }
      R[op.key] = { state: 'rb_intent' }; jv.rollback.lease.until = clock() + leaseMs; await at(hooks, 'rb_before_intent_persist', { op }); await J.save(); await at(hooks, 'rb_after_intent_persist', { op });
      const cur = await adapter.get(op.key); let res;
      const ours = cur && (op.newHash ? hashVal(cur.value) === op.newHash : true) && (op.version == null || cur.version === op.version);
      if (op.kind === 'overwrite') {
        if (cur && hashVal(cur.value) === op.priorHash && !ours) res = 'restored'; // already restored (prior rollback attempt committed but its journal write was lost)
        else if (!ours) res = 'changedSince';
        else { try { const m = await adapter.compareAndSet(op.key, cur.version, op.prior); res = m.ok ? 'restored' : 'changedSince'; } catch (e) { if (crashed(e)) throw e; const c2 = await adapter.get(op.key); if (c2 && hashVal(c2.value) === op.priorHash) res = 'restored'; else throw e; } }
      } else {
        if (!cur) res = 'removed';
        else if (!ours) res = 'changedSince';
        else if (typeof adapter.deleteIfVersion !== 'function') res = 'unsupported';
        else { try { const d = await adapter.deleteIfVersion(op.key, cur.version); res = d.ok ? 'removed' : 'changedSince'; } catch (e) { if (crashed(e)) throw e; if (!(await adapter.get(op.key))) res = 'removed'; else throw e; } }
      }
      await at(hooks, 'rb_after_mutation', { op }); R[op.key] = { state: res }; await J.save();
    }
  } catch (e) {
    if (crashed(e)) throw e; failure = e;
  }
  const sum = rbSummary(jv.rollback); const complete = !failure && !sum.changedSince.length && !sum.unsupported.length;
  jv.rollback.state = failure ? 'interrupted' : complete ? 'complete' : 'incomplete'; jv.rollback.lease = null; jv.rollback.error = failure ? (failure.code || 'error') : null; jv.status = complete ? 'rolled_back' : 'rollback_incomplete';
  try { await J.save(); } catch { /* journal lost the race: evidence stays as last saved */ }
  if (failure && failure.code === 'journal_conflict') throw failure;
  return { status: jv.status, ...sum, ...(failure ? { error: failure.code || 'error', note: 'Rollback was interrupted; call rollbackImport again to resume it. Completed steps are not repeated.' } : {}) };
}
function rbSummary(rb) { const e = Object.entries(rb?.ops || {}); const pick = s => e.filter(([, v]) => v.state === s).map(([k]) => k); return { restored: pick('restored'), removed: pick('removed'), changedSince: [...pick('changedSince'), ...pick('rb_intent')], unsupported: pick('unsupported') }; }

// ---------------------------------------------------------------- Phase 4.2f: read-only journal listing + recovery preview for the Storage panel
// Truth rules: everything here is a READ. No record VALUES are ever returned (only masked key labels, op kinds and states). Recovery in this system is
// write-ahead journal + READ-BASED reconciliation; it is NOT an atomic transaction and the UI must never describe it as one. A preview is a snapshot:
// recoverImport()/rollbackImport() re-read every record again before they act.
const JOURNAL_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
export const isJournalId = id => typeof id === 'string' && JOURNAL_ID_RE.test(id);
const maskKey = (key, owner) => String(key).split(String(owner)).join('‹you›').slice(0, 90);
const LIST_CAP = 40;
const labels = (keys, owner) => ({ items: keys.slice(0, LIST_CAP).map(k => maskKey(k, owner)), total: keys.length, more: Math.max(0, keys.length - LIST_CAP) });
function journalFacts(jv, now) {
  const ops = Array.isArray(jv.ops) ? jv.ops : normalizeOps(jv); const count = s => ops.filter(o => o.state === s).length;
  const leaseActive = jv.status === 'applying' && !!jv.lease && jv.lease.until > now; const rbRunning = jv.rollback?.state === 'running' && (jv.rollback.lease?.until || 0) > now; const rbStale = jv.rollback?.state === 'running' && !rbRunning;
  const rb = rbSummary(jv.rollback); const inProgress = leaseActive || rbRunning; const settled = ['complete', 'rolled_back'].includes(jv.status);
  const interrupted = (jv.status === 'applying' && !leaseActive) || ['failed', 'interrupted', 'rollback_incomplete'].includes(jv.status) || rbStale || jv.rollback?.state === 'interrupted';
  const counts = { total: ops.length, confirmed: count('confirmed'), intent: count('intent'), planned: count('planned'), conflict: count('conflict'), skippedIdentical: count('skipped_identical') };
  const needsAttention = counts.conflict > 0 || rb.changedSince.length > 0 || rb.unsupported.length > 0 || jv.status === 'rollback_incomplete' || jv.rollback?.state === 'interrupted';
  const canRecover = Array.isArray(jv.ops) && !inProgress && !settled && (counts.intent > 0 || ['applying', 'failed'].includes(jv.status));
  const canRollback = !inProgress && jv.status !== 'rolled_back' && (counts.confirmed > 0 || counts.intent > 0 || jv.status === 'rollback_incomplete' || jv.rollback?.state === 'interrupted');
  return { ops, counts, leaseActive, rbRunning, inProgress, interrupted, needsAttention, canRecover, canRollback, rb };
}
/** Owner's import journals, newest first, as safe summaries. Pure read. */
export async function listImportJournals(adapter, owner, { now = Date.now, limit = 50 } = {}) {
  const t = now(); const rows = await adapter.list(`importjournal:${owner}:`, Math.min(200, limit * 2));
  const journals = rows.map(r => { const jv = r.value; const f = journalFacts(jv, t);
    return { journalId: r.key.slice(`importjournal:${owner}:`.length), status: jv.status, schema: jv.schema || 1, startedAt: jv.startedAt || null, bundleSha12: String(jv.bundleSha256 || '').slice(0, 12) || null, error: jv.error || null,
      importRunning: f.leaseActive, rollback: jv.rollback ? { state: jv.rollback.state, attempts: jv.rollback.attempts || 0, running: f.rbRunning, error: jv.rollback.error || null, restored: f.rb.restored.length, removed: f.rb.removed.length, changedSince: f.rb.changedSince.length, unsupported: f.rb.unsupported.length } : null,
      ops: f.counts, interrupted: f.interrupted, needsAttention: f.needsAttention, canRecover: f.canRecover, canRollback: f.canRollback }; })
    .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)).slice(0, limit);
  return { journals, interruptedCount: journals.filter(j => j.interrupted).length, atomic: false, method: 'write-ahead journal + read-based reconciliation (not an atomic transaction)', scope: 'journals of the signed-in owner only' };
}
/** What recovery / rollback WOULD do right now, decided from the real stored records. Pure read; mutates nothing, including the journal. */
export async function previewImportRecovery(adapter, owner, journalId, { now = Date.now } = {}) {
  const id = String(journalId); const j = await adapter.get(`importjournal:${owner}:${id}`); if (!j) throw err('journal_not_found', 'No such import journal.', 404);
  const jv = j.value; const f = journalFacts(jv, now()); const R = jv.rollback?.ops || {};
  const reconcile = { applies: f.canRecover, ops: [] }; const rb = { available: f.canRollback, wouldRestore: [], wouldRemove: [], leaveChanged: [], alreadyRestored: [], notAppliedByImport: [], unsupported: [], unknown: [] };
  for (const op of [...f.ops].reverse()) {
    if (op.state === 'intent') { const rc = await reconcileOp(adapter, op); reconcile.ops.push({ key: maskKey(op.key, owner), kind: op.kind, from: 'intent', predicted: rc.outcome }); }
  }
  if (f.canRollback) for (const op of [...f.ops].reverse()) {
    if (op.kind === 'skip' || ['skipped_identical', 'planned', 'conflict'].includes(op.state)) { rb.notAppliedByImport.push(op.key); continue; }
    if (['restored', 'removed'].includes(R[op.key]?.state)) { rb.alreadyRestored.push(op.key); continue; }
    let version = op.version; if (op.state === 'intent') { const rc = await reconcileOp(adapter, op); if (rc.outcome !== 'applied') { rb.notAppliedByImport.push(op.key); continue; } version = rc.version; }
    const cur = await adapter.get(op.key); const ours = !!cur && (op.newHash ? hashVal(cur.value) === op.newHash : true) && (version == null || cur.version === version);
    if (op.kind === 'overwrite') { if (cur && hashVal(cur.value) === op.priorHash && !ours) rb.alreadyRestored.push(op.key); else if (!ours) rb.leaveChanged.push(op.key); else rb.wouldRestore.push(op.key); }
    else { if (!cur) rb.alreadyRestored.push(op.key); else if (!ours) rb.leaveChanged.push(op.key); else if (typeof adapter.deleteIfVersion !== 'function') rb.unsupported.push(op.key); else rb.wouldRemove.push(op.key); }
  }
  const lab = k => labels(rb[k], owner);
  return { journalId: id, status: jv.status, readOnly: true, previewAt: now(), atomic: false, method: 'write-ahead journal + read-based reconciliation (not an atomic transaction)',
    importRunning: f.leaseActive, rollbackRunning: f.rbRunning,
    recover: { applies: reconcile.applies, ops: reconcile.ops.slice(0, LIST_CAP), predictedConflicts: reconcile.ops.filter(o => o.predicted === 'conflict').length, note: 'Recover only settles the JOURNAL from the stored records. It does not change your data.' },
    rollback: { available: rb.available, wouldRestore: lab('wouldRestore'), wouldRemove: lab('wouldRemove'), leaveChanged: lab('leaveChanged'), alreadyRestored: lab('alreadyRestored'), notAppliedByImport: lab('notAppliedByImport'), unsupported: lab('unsupported'),
      note: 'Rollback changes your data: it restores prior values or removes records this import created, one at a time, and never touches a record changed since the import. It is resumable and idempotent, not atomic.' },
    needsAttention: f.needsAttention || rb.leaveChanged.length > 0 || reconcile.ops.some(o => o.predicted === 'conflict') };
}
/** After a recover/rollback call: did the journal status the caller is about to report actually reach storage? true / false / null (could not re-read). */
export async function verifyJournalStatus(adapter, owner, journalId, expected) {
  try { const j = await adapter.get(`importjournal:${owner}:${String(journalId)}`); return !!j && j.value.status === expected; } catch { return null; }
}
