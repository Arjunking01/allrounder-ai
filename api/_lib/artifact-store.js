// Phase D.1 — mission-scoped input/output artifact BYTE storage. Metadata lives in the existing KV adapter (same contract as MissionStore);
// bytes live on the LOCAL filesystem under a per-owner/per-mission directory. Storage honesty: this is process-host storage, NOT globally durable.
// Durable only when ALLROUNDER_ARTIFACT_DIR points at a persistent same-host disk; otherwise it is a temp dir that may vanish on restart (see storageReport()).
// Paths never contain user-supplied names: only sha-derived owner hash, validated mission id, and generated blob ids.
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile, readFile, rename, rm, stat, readdir } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { ALLOWED_CONTENT_TYPES } from './artifact-backends.js';
export const ARTIFACT_LIMITS = { maxFileBytes: 25 * 1024 * 1024, maxMissionBytes: 100 * 1024 * 1024, maxFilesPerMission: 50 };
const e = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const sha = b => createHash('sha256').update(b).digest('hex');
const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const safeName = n => String(n || 'file').split(/[\\/]/).pop().replace(/[^\w.\- ]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file';
export class ArtifactStore {
  constructor(adapter, { root, limits = {}, durable = false, backend = null, now = () => Date.now(), claimTtlMs = 10 * 60_000 } = {}) { this.a = adapter; this.backend = backend; /* null = explicit local-only mode */ this.root = resolve(root || process.env.ALLROUNDER_ARTIFACT_DIR || join(tmpdir(), 'allrounder-artifacts')); this.L = { ...ARTIFACT_LIMITS, ...limits }; this.durable = durable || !!process.env.ALLROUNDER_ARTIFACT_DIR; this.hooks = {}; this.now = now; this.claimTtlMs = claimTtlMs; }
  async #at(point, info = {}) { if (this.hooks.at) await this.hooks.at(point, info); } // deterministic-test seam ONLY (tests park a worker at a named point); never set in production
  storageReport() {
    if (this.backend) { const b = this.backend; return { kind: b.kind, scope: 'object-storage', durable: b.globallyDurable, globallyDurable: b.globallyDurable, verifiedLive: b.verifiedLive, metadataIn: 'shared-metadata-database', note: b.verifiedLive ? 'Bytes live in private object storage; metadata lives in the shared database.' : b.globallyDurable ? 'Configured as object storage but NOT live-verified by the owner: treat durability as unproven.' : 'This backend does not claim global durability (test/mock backend).', limits: this.L }; }
    return { kind: 'local-filesystem', root: 'configured', durable: this.durable, scope: 'this-host-only', globallyDurable: false, note: this.durable ? 'Bytes persist on THIS host\'s disk only; other server instances cannot read them. Export release archives you need to keep.' : 'Temporary storage: bytes may be lost on restart or between serverless instances. Not globally durable.', limits: this.L }; }
  ownerDir(owner) { if (!owner) throw e('owner_required', 'Session required.', 401); return join(this.root, sha(String(owner)).slice(0, 32)); }
  missionDir(owner, missionId) { if (!ID.test(String(missionId))) throw e('invalid_mission_id', 'Invalid mission id.'); return join(this.ownerDir(owner), String(missionId)); }
  /** Resolve inside the mission dir; refuses anything that escapes it. */
  inside(owner, missionId, ...parts) { const base = this.missionDir(owner, missionId); const p = resolve(base, ...parts); if (p !== base && !p.startsWith(base + sep)) throw e('path_escape', 'Path escapes the mission boundary.', 403); return p; }
  #key(missionId, blobId) { if (!ID.test(String(missionId))) throw e('invalid_mission_id', 'Invalid mission id.'); return `blob:${missionId}:${blobId}`; } // Phase 4.2k: the metadata key is built only from validated ids
  /** Page through ALL metadata rows of one mission (Phase 4.2g). Never truncates: a stalled cursor or a page cap fails loudly. Tombstones/failed rows count toward the scan, so a mission can exceed one page. */
  async #allRows(missionId, { pageSize = 500, maxPages = 400 } = {}) {
    if (!ID.test(String(missionId))) throw e('invalid_mission_id', 'Invalid mission id.');
    const prefix = `blob:${missionId}:`; const size = Math.max(1, Math.min(pageSize, Number(this.a.maxListLimit) || pageSize)); const seen = new Set(); const out = []; let after = '';
    for (let pages = 0; pages < maxPages; pages++) {
      const page = await this.a.list(prefix, size, { after }); if (!Array.isArray(page)) throw e('artifact_list_incomplete', 'Metadata store returned a malformed page; scan refused.', 503);
      let fresh = 0; for (const r of page) { if (!r || typeof r.key !== 'string' || !r.key.startsWith(prefix)) throw e('artifact_list_incomplete', 'Metadata store returned a record outside the requested prefix; scan refused.', 503); if (r.key <= after) throw e('artifact_list_incomplete', 'Metadata store ignored the cursor; scan refused.', 503); if (!seen.has(r.key)) { seen.add(r.key); out.push(r); fresh++; } }
      if (page.length < size) return out; if (!fresh) throw e('artifact_list_incomplete', 'Metadata pagination made no progress; scan refused.', 503);
      after = page[page.length - 1].key;
    }
    throw e('artifact_list_incomplete', 'Metadata scan exceeded the page cap; refused instead of truncating.', 503);
  }
  async #usage(owner, missionId) { const rows = (await this.#allRows(missionId)).filter(r => r.value.owner === owner && !['deleted', 'failed'].includes(r.value.status)); return { count: rows.length, bytes: rows.reduce((s, r) => s + r.value.size, 0), rows }; }
  async usage(owner, missionId) { const u = await this.#usage(owner, missionId); return { count: u.count, bytes: u.bytes, limits: this.L }; }
  /** Store bytes. `mission` must be the already ownership-checked mission (callers use MissionStore.get). Verifies checksum before AND after the write. */
  async put(owner, mission, { kind, name, buf, expectedSha256 = null, stage = 'input', contentType = 'application/octet-stream' }) {
    if (!ALLOWED_CONTENT_TYPES.includes(contentType)) throw e('unsupported_content_type', 'Content type is not allowed for artifacts.', 415);
    if (!mission || mission.owner && mission.owner !== owner) throw e('not_found', 'Mission not found.', 404);
    if (!['input', 'output', 'manifest'].includes(kind)) throw e('invalid_artifact_kind', 'Invalid artifact kind.');
    if (!Buffer.isBuffer(buf)) throw e('not_a_buffer', 'Bytes required.'); if (buf.length === 0) throw e('empty_artifact', 'Empty artifact.');
    if (buf.length > this.L.maxFileBytes) throw e('file_quota', `Artifact exceeds ${this.L.maxFileBytes} bytes.`, 413);
    const digest = sha(buf); if (expectedSha256 && expectedSha256 !== digest) throw e('checksum_mismatch', 'Checksum differs from the expected value.', 409);
    // Phase 4.2l: the quota / duplicate / version decision and the metadata intent are one critical section per mission INSIDE THIS PROCESS (reproduced: 6 x 40 B against a 100 B limit stored 240 B without it).
    // Phase 4.2m: cross-instance correctness does NOT depend on that lock. It rests on the adapter's atomic primitives (putIfAbsent / compareAndSet) and holds for any number of ArtifactStore instances
    // sharing one adapter, exactly to the adapter's atomicity (MemoryAdapter: one process; FileAdapter: one host; Upstash/Turso: as linearizable as the service — NOT live-verified here).
    //   1) CLAIM   `blobclaim:` one record per (mission, content, name, kind). First writer wins; losers collapse onto the winner's row. A takeover (stale/failed claim) bumps `fencing`.
    //   2) LEDGER  `blobusage:` ONE record per mission holding a reservation per blobId. Admission is a CAS on that record (limits are checked against the entries it already holds); every settlement
    //              (commit / release / reconcile) edits ONE entry by its blobId, so a release is idempotent and reconcile MERGES via CAS — it can never overwrite a concurrent reservation.
    //   3) FENCED COMMIT: the commit point is a CAS on the claim, which must still carry THIS attempt's blobId + fencing token. A taken-over worker loses that CAS, removes its own bytes/row and releases
    //              its own reservation; it can never publish a row or overwrite the new holder's result.
    // Failure semantics: definitive failure => release the reservation + fail the claim (a retry takes it over). UNCERTAIN outcome (object backend could not confirm) => reservation and 'uploading' row are KEPT; reconcile() settles them.
    // Drift is only ever a transient OVERCOUNT (the safe direction): reconcile reaps an entry only when its row is dead AND the entry is older than the claim TTL; commit re-admits an entry reaped from a slow worker.
    const release = await this.#lock(owner, mission.id);
    try { return await this.#putLocked({ owner, mission, kind, name, buf, stage, contentType, digest, release }); } finally { release(); }
  }
  #locks = new Map();
  async #lock(owner, missionId) { const k = `${owner}:${missionId}`; const prev = this.#locks.get(k) || Promise.resolve(); let open; const mine = new Promise(r => { open = r; }); const chain = prev.then(() => mine); this.#locks.set(k, chain); await prev; let done = false; return () => { if (done) return; done = true; open(); if (this.#locks.get(k) === chain) this.#locks.delete(k); }; }
  async #dupValid(claimKey, row) { if (['stored', 'processed'].includes(row.status)) return true; if (row.status !== 'uploading') return false; const c = await this.a.get(claimKey); return !!c && c.value.blobId === row.blobId && c.value.status !== 'failed' && !(c.value.status === 'reserved' && this.now() - c.value.createdAt >= this.claimTtlMs); } // an 'uploading' row is only a duplicate if it is the LIVE claim holder's row (a stale reservation's row must not block its own takeover)
  async #putLocked({ owner, mission, kind, name, buf, stage, contentType, digest, release }) {
    const nm = safeName(name); const claimKey = this.#claimKey(mission.id, digest, kind, nm);
    const findDup = async rows => { for (const r of rows) if (r.value.sha256 === digest && r.value.name === nm && r.value.kind === kind && await this.#dupValid(claimKey, r.value)) return r; return null; };
    let rows = (await this.#usage(owner, mission.id)).rows; let dup = await findDup(rows);
    if (dup && !this.backend && dup.value.status !== 'uploading') { // Phase 4.2k: local mode - a "duplicate" whose bytes are gone (temp dir cleared / another instance) must be re-stored, not reported as stored
      const present = await stat(this.inside(owner, mission.id, 'blobs', `${dup.value.blobId}.bin`)).then(st => st.size === dup.value.size, () => false);
      if (!present) { const w = await this.a.compareAndSet(dup.key, dup.version, { ...dup.value, status: 'failed', failureClass: 'bytes_missing', failedAt: this.now() }).catch(() => ({ ok: false })); if (!w.ok) throw e('conflict', 'Stored metadata is stale and could not be repaired; retry.', 409); await this.#release(mission.id, dup.value.blobId); rows = (await this.#usage(owner, mission.id)).rows; dup = await findDup(rows); }
    }
    if (dup) return { ...dup.value, duplicate: true, ...(dup.value.status === 'uploading' ? { inProgress: true } : {}) };
    const version = rows.filter(r => r.value.name === nm && r.value.kind === kind).length + 1; const blobId = `b${this.now().toString(36)}${randomBytes(4).toString('hex')}`;
    let claim = await this.#acquireClaim(claimKey, blobId, owner);
    if (!claim) { // another worker (possibly another instance) holds the claim: collapse onto its row, wait briefly for a live reservation, or take over a stale/failed claim by CAS
      const settled = await this.#awaitClaimResolution(claimKey, mission.id, owner);
      if (settled && settled.row) return { ...settled.row, duplicate: true, ...(settled.row.status === 'uploading' ? { inProgress: true } : {}) };
      const cur = settled ? settled.claim : await this.a.get(claimKey);
      const row = cur ? await this.a.get(this.#key(mission.id, cur.value.blobId)) : null;
      if (row && row.value.owner === owner && ['stored', 'processed', 'uploading'].includes(row.value.status) && await this.#dupValid(claimKey, row.value)) return { ...row.value, duplicate: true, ...(row.value.status === 'uploading' ? { inProgress: true } : {}) };
      claim = await this.#takeoverClaim(claimKey, cur, blobId, owner);
      if (!claim) throw e('conflict', 'Concurrent upload of the same artifact; retry.', 409);
    }
    const ctx = { owner, mission, kind, nm, buf, digest, version, stage, blobId, contentType, claimKey, fencing: claim.fencing };
    try { await this.#admit(mission.id, blobId, buf.length, claim.fencing); } catch (x) { await this.#failClaim(claimKey, blobId, claim.fencing, owner); throw x; }
    try { await this.#at('afterAdmit', { blobId, fencing: claim.fencing }); return this.backend ? await this.#putObject({ ...ctx, release }) : await this.#putLocal(ctx); }
    catch (x) {
      if (x.superseded) { // fenced out: this attempt already rolled itself back. Answer with the winner's row if there is one (idempotent), else report the conflict.
        const cur = await this.a.get(claimKey); const row = cur ? await this.a.get(this.#key(mission.id, cur.value.blobId)) : null;
        if (row && row.value.owner === owner && ['stored', 'processed', 'uploading'].includes(row.value.status) && await this.#dupValid(claimKey, row.value)) return { ...row.value, duplicate: true, ...(row.value.status === 'uploading' ? { inProgress: true } : {}) };
        throw x;
      }
      if (x.uncertain) await this.#fenceCommit(claimKey, blobId, claim.fencing, owner); // keep reservation + 'uploading' row; a retry finds the in-progress row, reconcile() settles it
      else { await this.#release(mission.id, blobId); await this.#failClaim(claimKey, blobId, claim.fencing, owner); }
      throw x;
    }
  }
  #claimKey(missionId, digest, kind, nm) { return `blobclaim:${missionId}:${digest.slice(0, 32)}:${kind}:${sha(nm).slice(0, 16)}`; }
  async #awaitClaimResolution(claimKey, missionId, owner, { tries = 25, waitMs = 40 } = {}) { // bounded wait for a live claim to settle; never guesses — reads the claim + row each time
    for (let i = 0; i < tries; i++) {
      const cur = await this.a.get(claimKey); if (!cur || cur.value.owner !== owner) return null;
      const row = await this.a.get(this.#key(missionId, cur.value.blobId));
      if (row && row.value.owner === owner && ['stored', 'processed', 'uploading'].includes(row.value.status) && await this.#dupValid(claimKey, row.value)) return { claim: cur, row: row.value };
      if (cur.value.status === 'failed' || (cur.value.status === 'reserved' && this.now() - cur.value.createdAt >= this.claimTtlMs)) return { claim: cur };
      if (cur.value.status === 'completed' && (!row || !['stored', 'processed', 'uploading'].includes(row.value.status))) return { claim: cur }; // completed but row dead: take-over path handles it
      await new Promise(r => setTimeout(r, waitMs));
    }
    return null; // still a live reservation: the takeover check refuses live steals -> conflict
  }
  async #acquireClaim(claimKey, blobId, owner) { const w = await this.a.putIfAbsent(claimKey, { blobId, owner, status: 'reserved', fencing: 1, createdAt: this.now() }); return w.ok ? { fencing: 1 } : null; }
  async #takeoverClaim(claimKey, cur, blobId, owner) { // only a stale reservation or a failed/completed claim whose row is dead may be taken over — by CAS, bumping the fencing token
    if (!cur || cur.value.owner !== owner) return null;
    if (cur.value.status === 'reserved' && this.now() - cur.value.createdAt < this.claimTtlMs) return null; // live reservation of another in-flight upload: never stolen
    const fencing = (cur.value.fencing || 0) + 1;
    const w = await this.a.compareAndSet(claimKey, cur.version, { blobId, owner, status: 'reserved', fencing, createdAt: this.now() }).catch(() => ({ ok: false }));
    return w.ok ? { fencing } : null;
  }
  /** THE COMMIT POINT. Succeeds only if the claim still names this attempt (blobId + fencing) and is still 'reserved'; the CAS makes check-and-set atomic. */
  async #fenceCommit(claimKey, blobId, fencing, owner) {
    const cur = await this.a.get(claimKey);
    if (!cur || cur.value.owner !== owner || cur.value.blobId !== blobId || cur.value.fencing !== fencing || cur.value.status !== 'reserved') return false;
    const w = await this.a.compareAndSet(claimKey, cur.version, { ...cur.value, status: 'completed', settledAt: this.now() }).catch(() => ({ ok: false }));
    return !!w.ok;
  }
  async #failClaim(claimKey, blobId, fencing, owner) { // fenced: a taken-over worker can never fail the NEW holder's claim
    for (let i = 0; i < 4; i++) { const cur = await this.a.get(claimKey); if (!cur || cur.value.blobId !== blobId || cur.value.fencing !== fencing || cur.value.owner !== owner || cur.value.status === 'failed') return; const w = await this.a.compareAndSet(claimKey, cur.version, { ...cur.value, status: 'failed', settledAt: this.now() }).catch(() => ({ ok: false })); if (w.ok) return; }
  }
  // ---- reservation ledger: `blobusage:<mission>` = { v: 2, entries: { [blobId]: { bytes, at, fencing, state } } } — one CAS-managed record; every edit touches ONE entry by its identity ----
  #ledgerKey(missionId) { if (!ID.test(String(missionId))) throw e('invalid_mission_id', 'Invalid mission id.'); return `blobusage:${missionId}`; }
  #ledgerOk = v => !!v && typeof v === 'object' && v.v === 2 && v.entries && typeof v.entries === 'object' && !Array.isArray(v.entries);
  async #seedEntries(missionId) { const entries = {}; for (const r of await this.#allRows(missionId)) if (!['deleted', 'failed'].includes(r.value.status)) entries[r.value.blobId] = { bytes: r.value.size, at: r.value.createdAt || 0, fencing: 0, state: 'committed' }; return entries; } // bootstrap from rows ONLY when no valid ledger exists yet
  /** CAS loop: fn(entries) -> new entries | null (no change). Returns { changed, entries }. Never replaces the record from stale data: every attempt re-reads. */
  async #ledgerEdit(missionId, fn) {
    const key = this.#ledgerKey(missionId);
    for (let i = 0; i < 32; i++) {
      const cur = await this.a.get(key); const entries = this.#ledgerOk(cur?.value) ? structuredClone(cur.value.entries) : await this.#seedEntries(missionId);
      const next = await fn(entries); if (next === null) return { changed: false, entries };
      const val = { v: 2, entries: next }; const w = cur ? await this.a.compareAndSet(key, cur.version, val) : await this.a.putIfAbsent(key, val);
      if (w.ok) return { changed: true, entries: next };
    }
    throw e('conflict', 'Could not atomically update the storage reservation ledger; retry.', 409);
  }
  #totals(entries) { const v = Object.values(entries); return { count: v.length, bytes: v.reduce((s, x) => s + x.bytes, 0) }; }
  #checkQuota(entries, bytes) { const t = this.#totals(entries); if (t.count >= this.L.maxFilesPerMission) throw e('mission_file_quota', 'Mission artifact count limit reached.', 413); if (t.bytes + bytes > this.L.maxMissionBytes) throw e('mission_quota', 'Mission storage quota exceeded.', 413); }
  async #admit(missionId, blobId, bytes, fencing) { // atomic per slot: limits are checked against the entries the SAME record already holds
    await this.#ledgerEdit(missionId, entries => { if (entries[blobId]) return null; this.#checkQuota(entries, bytes); return { ...entries, [blobId]: { bytes, at: this.now(), fencing, state: 'reserved' } }; });
  }
  async #ledgerCommit(missionId, blobId, bytes, fencing) { // reserved -> committed; if reconcile reaped a slow worker's entry, re-admit it (with the quota check) before publishing
    await this.#ledgerEdit(missionId, entries => { const x = entries[blobId]; if (x) return x.state === 'committed' ? null : { ...entries, [blobId]: { ...x, state: 'committed' } }; this.#checkQuota(entries, bytes); return { ...entries, [blobId]: { bytes, at: this.now(), fencing, state: 'committed' } }; });
  }
  /** Idempotent: settles the reservation named by blobId exactly once. Returns true only for the call that actually removed it. */
  async #release(missionId, blobId) { let removed = false; try { await this.#ledgerEdit(missionId, entries => { if (!entries[blobId]) return null; removed = true; const { [blobId]: _gone, ...rest } = entries; return rest; }); } catch { removed = false; /* drift is an overcount; reconcile reaps it */ } return removed; }
  async usageLedger(missionId) { const cur = await this.a.get(this.#ledgerKey(missionId)); const entries = this.#ledgerOk(cur?.value) ? cur.value.entries : {}; return { ...this.#totals(entries), entries }; }
  /** Reconcile the ledger with rows by MERGING: reap an entry only if its row is dead (fresh read) AND it is older than the claim TTL; add entries for live rows that have none. Never replaces the record. */
  async #reconcileLedger(owner, missionId, { now = this.now() } = {}) {
    const snapshot = (await this.#allRows(missionId)).filter(r => r.value.owner === owner); await this.#at('afterRowsScan', { missionId });
    const live = r => r && !['deleted', 'failed'].includes(r.value.status); const rep = { reaped: [], added: [] };
    for (let i = 0; i < 16; i++) {
      const key = this.#ledgerKey(missionId); const cur = await this.a.get(key); const have = this.#ledgerOk(cur?.value) ? cur.value.entries : null;
      const entries = have ? structuredClone(have) : {}; const reap = [], add = [];
      for (const [id, ent] of Object.entries(entries)) { const row = await this.a.get(this.#key(missionId, id)); if (!live(row) && now - ent.at >= this.claimTtlMs) reap.push(id); }
      for (const r of snapshot) { if (entries[r.value.blobId]) continue; const fresh = await this.a.get(this.#key(missionId, r.value.blobId)); if (live(fresh)) add.push(fresh.value); }
      if (!reap.length && !add.length && have) return rep;
      for (const id of reap) delete entries[id]; for (const v of add) entries[v.blobId] = { bytes: v.size, at: v.createdAt || 0, fencing: 0, state: 'committed' };
      await this.#at('beforeLedgerCas', { missionId });
      const val = { v: 2, entries }; const w = cur ? await this.a.compareAndSet(key, cur.version, val) : await this.a.putIfAbsent(key, val);
      if (w.ok) { rep.reaped = reap; rep.added = add.map(v => v.blobId); return rep; } // a concurrent reservation/settlement moved the record: loop re-reads, nothing is overwritten
    }
    throw e('conflict', 'Ledger reconcile could not settle against concurrent writers; retry.', 409);
  }
  async #putLocal({ owner, mission, kind, nm, buf, digest, version, stage, blobId, contentType, claimKey, fencing }) {
    const dir = this.inside(owner, mission.id, 'blobs'); await mkdir(dir, { recursive: true, mode: 0o700 }); const final = join(dir, `${blobId}.bin`), tmp = join(dir, `.${blobId}.tmp`);
    try {
      await writeFile(tmp, buf, { mode: 0o600 }); if (this.hooks.afterTmpWrite) await this.hooks.afterTmpWrite(tmp);
      const back = await readFile(tmp); if (sha(back) !== digest) throw e('checksum_mismatch', 'Post-write checksum mismatch; nothing was stored.', 500);
      await rename(tmp, final);
    } catch (x) { await rm(tmp, { force: true }); throw x; }
    await this.#at('afterBytes', { blobId, fencing });
    try { await this.#ledgerCommit(mission.id, blobId, buf.length, fencing); } catch (x) { await rm(final, { force: true }); throw x; }
    await this.#at('beforeFence', { blobId, fencing });
    if (!await this.#fenceCommit(claimKey, blobId, fencing, owner)) { await rm(final, { force: true }); await this.#release(mission.id, blobId); throw Object.assign(e('conflict', 'This upload was superseded by another worker; its bytes were discarded.', 409), { superseded: true }); }
    const meta = { blobId, owner, missionId: mission.id, kind, role: kind === 'input' ? 'input_archive' : kind === 'manifest' ? 'release_manifest' : 'release_archive', stage, name: nm, version, sha256: digest, size: buf.length, status: 'stored', createdAt: this.now(), processedAt: null, storage: 'local-filesystem', globallyDurable: false };
    let r; try { r = await this.a.putIfAbsent(this.#key(mission.id, blobId), meta); }
    catch (x) { let present; try { present = await this.a.get(this.#key(mission.id, blobId)); } catch { present = undefined; } if (present === null) await rm(final, { force: true }); /* Phase 4.2k: definitely no metadata -> no orphan bytes; unknown/present -> keep */ else x.uncertain = true; /* 4.2n: the row may exist (lost response) -> KEEP the reservation (never undercount a live row); a retry finds the row, reconcile settles the rest */ throw x; }
    if (!r.ok) { await rm(final, { force: true }); throw e('conflict', 'Blob id collision.', 409); }
    return meta;
  }
  async meta(owner, missionId, blobId) { if (!ID.test(String(blobId))) throw e('invalid_blob_id', 'Invalid artifact id.'); const r = await this.a.get(this.#key(missionId, blobId)); if (!r || r.value.owner !== owner || r.value.status === 'deleted') return null; return { ...r.value, _version: r.version }; }
  /** Read + re-verify bytes. Wrong owner/mission => not_found (no existence oracle). */
  async read(owner, missionId, blobId) {
    const m = await this.meta(owner, missionId, blobId); if (!m) throw e('not_found', 'Artifact not found.', 404);
    if (this.backend) {
      if (!['stored', 'processed'].includes(m.status)) throw e('artifact_not_ready', `Artifact is ${m.status}; it cannot be read yet.`, 409);
      const ob = await this.backend.get(this.backend.keyFor(owner, missionId, blobId)); // key recomputed from the verified owner, never taken from a stored/user value
      if (ob == null) throw e('bytes_missing', 'The stored object is missing from object storage (metadata exists but the bytes do not). Re-upload the source.', 410);
      if (ob.length !== m.size || sha(ob) !== m.sha256) throw e('checksum_mismatch', ob.length !== m.size ? 'Stored object is truncated or resized; checksum verification failed.' : 'Stored bytes fail checksum verification.', 409);
      return { meta: m, buf: ob };
    }
    let buf; try { buf = await readFile(this.inside(owner, missionId, 'blobs', `${blobId}.bin`)); } catch { throw e('bytes_missing', 'Artifact bytes are no longer on this host (temporary storage was cleared or another server instance holds them). Re-upload the source.', 410); }
    if (sha(buf) !== m.sha256) throw e('checksum_mismatch', 'Stored bytes fail checksum verification.', 409); return { meta: m, buf };
  }
  async markProcessed(owner, missionId, blobId, status = 'processed') { const m = await this.meta(owner, missionId, blobId); if (!m) throw e('not_found', 'Artifact not found.', 404); if (!['stored', 'processed'].includes(m.status)) throw e('artifact_not_ready', `Artifact is ${m.status}; it cannot be marked ${status}.`, 409); const { _version, ...v } = m; const w = await this.a.compareAndSet(this.#key(missionId, blobId), _version, { ...v, status, processedAt: Date.now() }); if (!w.ok) throw e('conflict', 'Concurrent update; retry.', 409); return true; }
  async list(owner, missionId) { return (await this.#usage(owner, missionId)).rows.map(r => r.value).sort((x, y) => x.createdAt - y.createdAt); }
  async remove(owner, missionId, blobId) {
    const m = await this.meta(owner, missionId, blobId);
    if (!m) { // 4.2n: a retry after a lost tombstone response — if (and only if) the row is genuinely deleted, settle ITS reservation now (idempotent by blobId); an unknown id or a live upload is never touched
      const raw = await this.a.get(this.#key(missionId, blobId)); if (raw && raw.value.owner === owner && raw.value.status === 'deleted') await this.#release(missionId, blobId); return false;
    }
    const { _version, ...v } = m;
    const settle = () => this.#release(missionId, blobId); // 4.2m: the tombstone stops the row counting; settle ITS reservation by identity (idempotent)
    if (this.backend) { // tombstone FIRST (intent), then delete the object; a failed object delete stays visible as objectDeleted:false and is retried by reconcile()
      const w = await this.a.compareAndSet(this.#key(missionId, blobId), _version, { ...v, status: 'deleted', deletedAt: this.now(), objectDeleted: false }); if (!w.ok) throw e('conflict', 'Concurrent update; retry.', 409);
      await settle(); await this.#deleteObject(owner, missionId, blobId); return true;
    }
    const w = await this.a.compareAndSet(this.#key(missionId, blobId), _version, { ...v, status: 'deleted', deletedAt: this.now() }); if (!w.ok) throw e('conflict', 'Concurrent update; retry.', 409); /* Phase 4.2k: never delete bytes unless the tombstone landed */ await settle(); await rm(this.inside(owner, missionId, 'blobs', `${blobId}.bin`), { force: true }); return true;
  }
  async cleanupMission(owner, missionId) { let n = 0; for (const r of await this.list(owner, missionId)) if (await this.remove(owner, missionId, r.blobId)) n++;
    if (this.backend) { const pending = (await this.#allRows(missionId)).filter(r => r.value.owner === owner && r.value.status === 'deleted' && r.value.objectDeleted === false).length; await rm(this.inside(owner, missionId, 'ws'), { recursive: true, force: true }); await rm(this.inside(owner, missionId, 'tmp'), { recursive: true, force: true }); return { removedBlobs: n, pendingObjectDeletes: pending }; }
    await rm(this.inside(owner, missionId, 'ws'), { recursive: true, force: true }); await rm(this.inside(owner, missionId, 'tmp'), { recursive: true, force: true }); return { removedBlobs: n }; }
  async #deleteObject(owner, missionId, blobId) {
    try { await this.backend.delete(this.backend.keyFor(owner, missionId, blobId)); } catch { return false; }
    const r = await this.a.get(this.#key(missionId, blobId)); if (r) await this.a.compareAndSet(this.#key(missionId, blobId), r.version, { ...r.value, objectDeleted: true }).catch(() => {}); return true;
  }
  async #putObject({ owner, mission, kind, nm, buf, digest, version, stage, blobId, contentType, release = () => {}, claimKey, fencing }) {
    const b = this.backend; const objectKey = b.keyFor(owner, mission.id, blobId); const key = this.#key(mission.id, blobId);
    const meta = { blobId, owner, missionId: mission.id, kind, role: kind === 'input' ? 'input_archive' : kind === 'manifest' ? 'release_manifest' : 'release_archive', stage, name: nm, version, sha256: digest, size: buf.length, contentType, status: 'uploading', createdAt: this.now(), processedAt: null, storage: b.kind, globallyDurable: b.globallyDurable, objectDeleted: null };
    // 1) metadata intent BEFORE bytes: an object with no metadata row can only be an orphan. The slow object transfer happens OUTSIDE the process-local lock.
    let w0; try { w0 = await this.a.putIfAbsent(key, meta); } finally { release(); } if (!w0.ok) throw e('conflict', 'Blob id collision.', 409);
    const markFailed = async x => { const cur = await this.a.get(key); if (cur && cur.value.status === 'uploading') await /* never overwrite a tombstone or a reconcile verdict */ this.a.compareAndSet(key, cur.version, { ...cur.value, status: 'failed', failureClass: x.code || 'unknown', failedAt: this.now() }).catch(() => {}); };
    const dropOwn = async () => { const c = await this.a.get(key); if (c && c.value.status !== 'deleted') await this.a.compareAndSet(key, c.version, { ...c.value, status: 'deleted', objectDeleted: false, deletedAt: this.now() }).catch(() => {}); await this.#deleteObject(owner, mission.id, blobId); };
    try { await b.put(objectKey, buf, { contentType, sha256: digest }); }
    catch (x) { if (x.outcomeUncertain) { x.uncertain = true; throw x; } await markFailed(x); throw x; } // ambiguous write: stays 'uploading' for reconcile(); definitive failure: 'failed', never retried here
    if (this.hooks.afterObjectPut) await this.hooks.afterObjectPut(objectKey);
    let head; try { head = await b.head(objectKey); } catch (x) { x.uncertain = true; throw x; } // object landed but could not be confirmed: stays 'uploading'
    if (!head || head.size !== buf.length) { await b.delete(objectKey).catch(() => {}); const x = e('upload_verify_failed', 'Object storage did not confirm the stored size; nothing was kept.', 502); await markFailed(x); throw x; }
    const cur = await this.a.get(key); // only an `uploading` row may become `stored`: a deleted/failed row must never be resurrected by a late finish
    if (!cur) throw e('conflict', 'Upload record vanished; nothing was kept.', 409);
    if (['stored', 'processed'].includes(cur.value.status)) return { ...cur.value }; // reconcile already verified and finalised it
    if (cur.value.status === 'deleted') { await this.#deleteObject(owner, mission.id, blobId); throw e('conflict', 'The artifact was deleted while it was uploading; nothing was kept.', 409); }
    if (cur.value.status !== 'uploading') throw e('conflict', `The upload was already marked ${cur.value.status}; retry the upload.`, 409);
    try { await this.#ledgerCommit(mission.id, blobId, buf.length, fencing); } catch (x) { await dropOwn(); throw x; }
    await this.#at('beforeFence', { blobId, fencing });
    if (!await this.#fenceCommit(claimKey, blobId, fencing, owner)) { await dropOwn(); await this.#release(mission.id, blobId); throw Object.assign(e('conflict', 'This upload was superseded by another worker; its object was discarded.', 409), { superseded: true }); }
    const cur2 = await this.a.get(key); if (!cur2 || cur2.value.status !== 'uploading') { if (cur2 && ['stored', 'processed'].includes(cur2.value.status)) return { ...cur2.value }; throw e('conflict', 'The upload changed while committing; retry the upload.', 409); }
    const w = await this.a.compareAndSet(key, cur2.version, { ...cur2.value, status: 'stored' }); if (!w.ok) throw e('conflict', 'Concurrent update; retry.', 409);
    return { ...cur2.value, status: 'stored' };
  }
  async reconcile(owner, missionId, { staleMs = 10 * 60_000, now = this.now(), deleteOrphans = false, checkExisting = false } = {}) {
    if (!this.backend) { const sweptTmp = await this.sweepTmp(owner, missionId); const ledger = await this.#reconcileLedger(owner, missionId, { now }); return { backend: 'local-filesystem', sweptTmp, ledger }; }
    const b = this.backend; const rep = { finalizedUploads: [], failedUploads: [], deletedObjects: [], pendingDeletes: [], missingObjects: [], orphans: [], deletedOrphans: [], errors: [] };
    const rows = (await this.#allRows(missionId)).filter(r => r.value.owner === owner);
    const setStatus = async (r, patch) => { const cur = await this.a.get(this.#key(missionId, r.value.blobId)); if (cur) await this.a.compareAndSet(this.#key(missionId, r.value.blobId), cur.version, { ...cur.value, ...patch }); };
    for (const r of rows) {
      const v = r.value; const ok = b.keyFor(owner, missionId, v.blobId);
      try {
        if (v.status === 'deleted' && v.objectDeleted === false) { (await this.#deleteObject(owner, missionId, v.blobId)) ? rep.deletedObjects.push(v.blobId) : rep.pendingDeletes.push(v.blobId); }
        else if (v.status === 'uploading' && now - v.createdAt >= staleMs) {
          const h = await b.head(ok);
          if (!h) { await setStatus(r, { status: 'failed', failureClass: 'upload_never_landed', failedAt: now }); rep.failedUploads.push(v.blobId); }
          else if (h.size !== v.size) { await b.delete(ok); await setStatus(r, { status: 'failed', failureClass: 'size_mismatch', failedAt: now }); rep.failedUploads.push(v.blobId); }
          else { const ob = await b.get(ok); if (ob && ob.length === v.size && sha(ob) === v.sha256) { await setStatus(r, { status: 'stored' }); rep.finalizedUploads.push(v.blobId); } else { await b.delete(ok); await setStatus(r, { status: 'failed', failureClass: 'corrupt_object', failedAt: now }); rep.failedUploads.push(v.blobId); } }
        } else if (checkExisting && ['stored', 'processed'].includes(v.status) && !(await b.head(ok))) rep.missingObjects.push(v.blobId);
      } catch (x) { rep.errors.push({ blobId: v.blobId, code: x.code || 'error' }); }
    }
    try {
      const byId = new Map(rows.map(r => [r.value.blobId, r.value]));
      for (const o of await b.listAll(b.prefixFor(owner, missionId))) { const id = String(o.key).split('/').pop(); let row = byId.get(id); if (!row) { const f = await this.a.get(this.#key(missionId, id)); if (f && f.value.owner === owner) row = f.value; } /* a row is written BEFORE its bytes, so a re-read after listing can never miss a live upload */ if (!row || row.status === 'failed' || row.status === 'deleted') { rep.orphans.push(id); if (deleteOrphans) { await b.delete(o.key); rep.deletedOrphans.push(id); } } }
    } catch (x) { rep.errors.push({ blobId: null, code: x.code || 'error' }); }
    for (const id of rep.failedUploads) await this.#release(missionId, id); // each failed row settles ITS reservation, exactly once
    try { rep.ledger = await this.#reconcileLedger(owner, missionId, { now }); } catch (x) { rep.errors.push({ blobId: null, code: x.code || 'error' }); }
    return rep;
  }
  async sweepTmp(owner, missionId) { let n = 0; const dir = this.inside(owner, missionId, 'blobs'); let names = []; try { names = await readdir(dir); } catch { return 0; } for (const f of names) if (f.startsWith('.') && f.endsWith('.tmp')) { await rm(join(dir, f), { force: true }); n++; } return n; }
}
