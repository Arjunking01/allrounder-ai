// Phase D.2 — isolated per-mission WORKING-COPY engine. Extracts only approved regular files from a STORED, checksum-verified archive,
// revalidating archive safety first. Never executes extracted code. The original archive blob is never modified.
// States: extracting -> ready (state.json is written atomically; a workspace stuck in `extracting` is an interrupted extraction and is cleaned by recover()).
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile, readFile, rename, rm, lstat, readdir } from 'node:fs/promises';
import { join, dirname, resolve, sep } from 'node:path';
import { inspectZip, readEntry, checkEntryName, DEFAULT_LIMITS } from './zip-inspector.js';
import { buildInventory, hasSecretContent } from './project-inventory.js';
const e = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const sha = b => createHash('sha256').update(b).digest('hex');
const SENSITIVE = /(^|\/)(\.env(\..*)?|\.npmrc|\.pypirc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)|[^/]*\.(pem|key|p12|pfx|jks)|credentials(\.json)?|secrets?\.(json|ya?ml|txt)|\.aws\/.*|\.ssh\/.*|service[-_]?account.*\.json)$/i;
const ENV_EXAMPLE = /(^|\/)\.env\.(example|sample|template)$/i;
export const SKIP_DIR = /(^|\/)(node_modules|\.git|\.vercel|\.next|dist|build|coverage|\.cache|\.turbo|__pycache__|\.venv)(\/|$)/;
export const isSensitiveName = p => SENSITIVE.test(p) && !ENV_EXAMPLE.test(p);
const WS_LIMITS = { maxFiles: 2000, maxFileBytes: 5 * 1024 * 1024, maxTotalBytes: 100 * 1024 * 1024, scanBytes: 512 * 1024 };
export class WorkspaceEngine {
  constructor(store, limits = {}) { this.store = store; this.L = { ...WS_LIMITS, ...limits }; this.hooks = {}; }
  wsRoot(owner, missionId, wsId) { if (!/^[A-Za-z0-9_-]{1,64}$/.test(wsId)) throw e('invalid_workspace_id', 'Invalid workspace id.'); return this.store.inside(owner, missionId, 'ws', wsId); }
  #stateFile(owner, missionId, wsId) { return join(this.wsRoot(owner, missionId, wsId), 'state.json'); }
  async #saveState(owner, missionId, st) { const f = this.#stateFile(owner, missionId, st.id), t = f + '.tmp'; await writeFile(t, JSON.stringify(st), { mode: 0o600 }); await rename(t, f); }
  async state(owner, missionId, wsId) { try { return JSON.parse(await readFile(this.#stateFile(owner, missionId, wsId), 'utf8')); } catch { return null; } }
  /** Safe path inside the workspace files dir: normalised, no traversal, no symlink anywhere on the path. */
  async resolveSafe(owner, missionId, wsId, rel, { forWrite = false } = {}) {
    const nm = checkEntryName(String(rel), 240); if (!nm.ok || String(rel).endsWith('/')) throw e('unsafe_path', `Unsafe path (${nm.reason || 'directory'}).`, 400);
    if (isSensitiveName(nm.name) || SKIP_DIR.test(nm.name)) throw e('protected_path', 'That path is protected (credentials, dependencies or build output).', 403);
    const base = join(this.wsRoot(owner, missionId, wsId), 'files'); const p = resolve(base, nm.name); if (!p.startsWith(base + sep)) throw e('path_escape', 'Path escapes the workspace.', 403);
    let cur = base; for (const seg of nm.name.split('/')) { cur = join(cur, seg); try { if ((await lstat(cur)).isSymbolicLink()) throw e('symlink_refused', 'Symlinks are refused.', 403); } catch (x) { if (x.code === 'symlink_refused') throw x; if (x.code !== 'ENOENT') throw x; if (!forWrite) throw e('file_not_found', 'File not found.', 404); break; } }
    return { path: p, rel: nm.name, base };
  }
  /** Create (or return the existing, idempotent) working copy from a stored input artifact. */
  async create(owner, mission, blobId, { now = Date.now() } = {}) {
    const { meta, buf } = await this.store.read(owner, mission.id, blobId); // verifies owner + checksum
    if (meta.kind !== 'input') throw e('not_an_input', 'Only input artifacts can seed a working copy.');
    const wsId = `w${meta.sha256.slice(0, 12)}`; const prev = await this.state(owner, mission.id, wsId);
    if (prev?.status === 'ready') return { ...prev, duplicate: true };
    const r = inspectZip(buf, { maxArchiveBytes: DEFAULT_LIMITS.maxArchiveBytes }); if (!r.ok) throw e(r.errors[0].code, r.errors[0].message, 422); // revalidate before extraction
    if (r.manifest.sha256 !== meta.sha256) throw e('checksum_mismatch', 'Archive changed since storage.', 409);
    const root = this.wsRoot(owner, mission.id, wsId); await rm(root, { recursive: true, force: true }); const filesDir = join(root, 'files'); await mkdir(filesDir, { recursive: true, mode: 0o700 });
    const st = { id: wsId, missionId: mission.id, sourceBlobId: blobId, sourceSha256: meta.sha256, status: 'extracting', createdAt: now, files: [], excluded: [], baseline: {} }; await this.#saveState(owner, mission.id, st);
    const files = []; const excluded = r.manifest.rejected.map(x => ({ path: x.name, reason: x.reason })); let total = 0;
    for (const en of r.manifest.entries) {
      if (en.type !== 'file') continue; if (files.length >= this.L.maxFiles) { excluded.push({ path: en.name, reason: 'file_count_limit' }); continue; }
      if (SKIP_DIR.test(en.name)) { excluded.push({ path: en.name, reason: 'dependency_or_build_output' }); continue; } if (isSensitiveName(en.name)) { excluded.push({ path: en.name, reason: 'sensitive_filename' }); continue; }
      if (en.nested) { excluded.push({ path: en.name, reason: 'nested_archive_not_expanded' }); continue; } if (en.uncompressedSize > this.L.maxFileBytes) { excluded.push({ path: en.name, reason: 'file_too_large' }); continue; }
      if ((total += en.uncompressedSize) > this.L.maxTotalBytes) throw e('workspace_quota', 'Working copy size limit exceeded.', 413);
      let data; try { data = readEntry(buf, en, { maxBytes: this.L.maxFileBytes }); } catch (x) { excluded.push({ path: en.name, reason: x.code || 'read_error' }); continue; }
      if (!data.subarray(0, 2048).includes(0) && hasSecretContent(data.subarray(0, this.L.scanBytes).toString('utf8'))) { excluded.push({ path: en.name, reason: 'credential_like_content' }); continue; }
      const dest = (await this.resolveSafe(owner, mission.id, wsId, en.name, { forWrite: true }).catch(x => { excluded.push({ path: en.name, reason: x.code }); return null; })); if (!dest) continue;
      await mkdir(dirname(dest.path), { recursive: true, mode: 0o700 }); await writeFile(dest.path, data, { mode: 0o600 }); files.push({ path: en.name, size: data.length, sha256: sha(data) });
      if (this.hooks.afterFile) await this.hooks.afterFile(files.length); // test hook: simulate interruption
    }
    st.files = files; st.excluded = excluded; st.baseline = Object.fromEntries(files.map(f => [f.path, f.sha256])); st.inventory = await buildInventory(filesDir, files, { excluded }); st.status = 'ready'; st.readyAt = Date.now();
    await this.#saveState(owner, mission.id, st); await this.store.markProcessed(owner, mission.id, blobId, 'working_copy_created'); return st;
  }
  async readFile(owner, missionId, wsId, rel) { const p = await this.resolveSafe(owner, missionId, wsId, rel); return readFile(p.path); }
  async writeFile(owner, missionId, wsId, rel, content) { const st = await this.state(owner, missionId, wsId); if (st?.status !== 'ready') throw e('workspace_not_ready', 'Working copy is not ready.', 409); const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content)); if (data.length > this.L.maxFileBytes) throw e('file_too_large', 'File too large.', 413); if (hasSecretContent(data.toString('utf8'))) throw e('credential_like_content', 'Refusing to write credential-like content.', 422); const p = await this.resolveSafe(owner, missionId, wsId, rel, { forWrite: true }); await mkdir(dirname(p.path), { recursive: true, mode: 0o700 }); await writeFile(p.path, data, { mode: 0o600 }); return { path: p.rel, sha256: sha(data), size: data.length }; }
  async deleteFile(owner, missionId, wsId, rel) { const p = await this.resolveSafe(owner, missionId, wsId, rel); await rm(p.path); return true; }
  async #walk(base, dir = base, out = []) { for (const d of await readdir(dir, { withFileTypes: true })) { const p = join(dir, d.name); if (d.isSymbolicLink()) throw e('symlink_refused', 'Symlink found in workspace.', 403); if (d.isDirectory()) await this.#walk(base, p, out); else if (d.isFile()) out.push(p.slice(base.length + 1).split(sep).join('/')); } return out; }
  /** Current file list with checksums + created/modified/deleted/unchanged against the baseline. */
  async changes(owner, missionId, wsId) {
    const st = await this.state(owner, missionId, wsId); if (!st) throw e('not_found', 'Working copy not found.', 404); const base = join(this.wsRoot(owner, missionId, wsId), 'files'); const now = []; for (const rel of (await this.#walk(base)).sort()) { const d = await readFile(join(base, rel)); now.push({ path: rel, size: d.length, sha256: sha(d) }); }
    const cur = Object.fromEntries(now.map(f => [f.path, f.sha256])); const c = { created: [], modified: [], deleted: [], unchanged: [] };
    for (const f of now) { if (!(f.path in st.baseline)) c.created.push(f.path); else if (st.baseline[f.path] !== f.sha256) c.modified.push(f.path); else c.unchanged.push(f.path); } for (const p of Object.keys(st.baseline)) if (!(p in cur)) c.deleted.push(p);
    return { files: now, changes: c };
  }
  /** Interrupted-extraction recovery: any workspace not `ready` is removed (the source archive is untouched, so it can simply be re-created). */
  async recover(owner, missionId) { const out = []; const dir = this.store.inside(owner, missionId, 'ws'); let ids = []; try { ids = await readdir(dir); } catch { return out; } for (const id of ids) { const st = await this.state(owner, missionId, id); if (st?.status !== 'ready') { await rm(join(dir, id), { recursive: true, force: true }); out.push({ id, action: 'removed_incomplete' }); } } return out; }
  async remove(owner, missionId, wsId) { await rm(this.wsRoot(owner, missionId, wsId), { recursive: true, force: true }); return true; }
}
