// Phase D.3 — release archive generator + checksum manifest. Builds a real ZIP from a mission working copy, VERIFIES it
// (central directory re-inspection, per-entry CRC/size, per-file SHA-256 against the workspace), and only then stores it atomically.
// Nothing is reported as packaged before verification passes. A failure stores nothing and leaves previous artifacts untouched.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
const { deflateRawSync } = zlib;
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); t[i] = c >>> 0; } return t; })();
const crc32 = typeof zlib.crc32 === 'function' ? zlib.crc32 : (buf, init = 0) => { const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf); let c = (init ^ 0xffffffff) >>> 0; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
import { inspectZip, readEntry } from './zip-inspector.js';
import { isSensitiveName, SKIP_DIR } from './workspace-engine.js';
import { hasSecretContent } from './project-inventory.js';
export const PACKAGING_VERSION = 'allrounder-release-1';
const e = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const sha = b => createHash('sha256').update(b).digest('hex');
const TEMP = /(^|\/)(\.DS_Store|Thumbs\.db|[^/]*\.(tmp|log|swp|bak|orig)|npm-debug\.log.*)$/i;
function dosTime(ms) { const d = new Date(ms); return { t: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1), d: ((Math.max(1980, d.getUTCFullYear()) - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate() }; }
/** Minimal deterministic ZIP writer (deflate, UTF-8 names, unix 0644 regular files). entries: [{name, data}] */
export function writeZip(entries, { time = Date.now() } = {}) {
  const locals = [], central = []; let off = 0; const { t, d } = dosTime(time);
  for (const en of entries) {
    const name = Buffer.from(en.name, 'utf8'), data = en.data, body = deflateRawSync(data), crc = crc32(data) >>> 0;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8); lh.writeUInt16LE(t, 10); lh.writeUInt16LE(d, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE((3 << 8) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10); ch.writeUInt16LE(t, 12); ch.writeUInt16LE(d, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE((0o100644 << 16) >>> 0, 38); ch.writeUInt32LE(off, 42);
    locals.push(lh, name, body); central.push(ch, name); off += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central), eo = Buffer.alloc(22); eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(entries.length, 8); eo.writeUInt16LE(entries.length, 10); eo.writeUInt32LE(cd.length, 12); eo.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eo]);
}
export class ReleasePackager {
  constructor(store, engine) { this.store = store; this.engine = engine; this.hooks = {}; }
  async package(owner, mission, wsId, { rootName = 'project', now = Date.now(), evidence = null } = {}) {
    if (evidence?.blocksRelease) throw e('release_blocked', 'An independent review recorded FAIL/CONFLICT for the approved plan; resolve it before packaging.', 409);
    const st = await this.engine.state(owner, mission.id, wsId); if (!st) throw e('not_found', 'Working copy not found.', 404); if (st.status !== 'ready') throw e('workspace_not_ready', 'Working copy is not ready.', 409);
    const root = String(rootName).replace(/[^\w.-]/g, '_').slice(0, 60) || 'project'; const cur = await this.engine.changes(owner, mission.id, wsId); const included = [], excluded = st.excluded.map(x => ({ ...x, stage: 'extraction' })), entries = [];
    for (const f of cur.files) {
      const why = SKIP_DIR.test(f.path) ? 'dependency_or_build_output' : isSensitiveName(f.path) ? 'sensitive_filename' : TEMP.test(f.path) ? 'temporary_file' : null; if (why) { excluded.push({ path: f.path, reason: why, stage: 'packaging' }); continue; }
      const data = await this.engine.readFile(owner, mission.id, wsId, f.path); if (sha(data) !== f.sha256) throw e('checksum_mismatch', 'Workspace file changed during packaging.', 409);
      if (!data.subarray(0, 2048).includes(0) && hasSecretContent(data.subarray(0, 512 * 1024).toString('utf8'))) { excluded.push({ path: f.path, reason: 'credential_like_content', stage: 'packaging' }); continue; }
      included.push({ path: f.path, size: data.length, sha256: f.sha256, status: cur.changes.created.includes(f.path) ? 'created' : cur.changes.modified.includes(f.path) ? 'modified' : 'unchanged' }); entries.push({ name: `${root}/${f.path}`, data });
    }
    if (!entries.length) throw e('nothing_to_package', 'No files to package.', 422);
    if (this.hooks.beforeBuild) await this.hooks.beforeBuild();
    const zip = writeZip(entries, { time: now }); const zipSha = sha(zip);
    // ---- verification (before anything is stored or reported) ----
    const r = inspectZip(zip, { maxArchiveBytes: this.store.L.maxFileBytes }); if (!r.ok) throw e('verification_failed', `Generated archive failed inspection: ${r.errors[0].code}.`, 500);
    const files = r.manifest.entries.filter(x => x.type === 'file'); if (files.length !== included.length || r.manifest.rejected.length) throw e('verification_failed', 'Entry count differs from the planned file list.', 500);
    const byName = new Map(files.map(x => [x.name, x])); for (const f of included) { const en = byName.get(`${root}/${f.path}`); if (!en) throw e('verification_failed', `Missing entry ${f.path}.`, 500); let d; try { d = readEntry(zip, en, { maxBytes: this.store.L.maxFileBytes }); } catch (x) { throw e('verification_failed', `Entry ${f.path} failed ${x.code}.`, 500); } if (sha(d) !== f.sha256) throw e('verification_failed', `Entry ${f.path} checksum differs.`, 500); }
    const archiveName = `${root}-release-${new Date(now).toISOString().slice(0, 10)}.zip`;
    const manifest = { packagingVersion: PACKAGING_VERSION, releaseStatus: 'verified', createdAt: new Date(now).toISOString(), missionId: mission.id, archive: { filename: archiveName, sha256: zipSha, size: zip.length, entryCount: r.manifest.entries.length, fileCount: included.length, rootDirectory: `${root}/` }, source: { artifactSha256: st.sourceSha256, workspaceId: wsId }, changes: { created: cur.changes.created, modified: cur.changes.modified, deleted: cur.changes.deleted }, files: included, excluded,
      evidence: evidence ? { kind: evidence.kind, workspaceDigest: evidence.digest || null, plan: evidence.plan, approval: evidence.plan ? { decidedBy: evidence.plan.decidedBy || null, decidedAt: evidence.plan.decidedAt || null, planHash: evidence.plan.planHash } : null, edits: (evidence.edits || []).slice(-200).map(x => ({ path: x.path, sha256: x.sha256, actor: x.actor, batchId: x.batchId, sourceTaskId: x.sourceTaskId || null, sourceTaskVerified: !!x.sourceTaskVerified, provenance: x.provenance ? { kind: x.provenance.kind, taskId: x.provenance.taskId || null, model: x.provenance.model || null, providerId: x.provenance.providerId || null, contentSha256: x.provenance.contentSha256 || null } : null })), provenanceSummary: evidence.provenanceSummary || null, provenanceNote: 'provenance records where bytes came from; it is not evidence of correctness', batches: (evidence.batches || []).map(b => ({ id: b.id, status: b.status })), reviews: (evidence.reviews || []).map(r => ({ reviewerType: r.reviewerType, reviewer: r.reviewer, reviewerTaskId: r.reviewerTaskId || null, provider: r.provider || null, model: r.model || null, verdict: r.verdict, verdictSource: r.verdictSource, independent: !!r.independent, stale: !!r.stale })), deterministicChecks: evidence.deterministicChecks, statuses: { project_tests: 'BLOCKED', project_build: 'BLOCKED', model_review: (evidence.reviews || []).some(r => !r.stale && r.verdict === 'PASS') ? 'PASS (review evidence only)' : 'NOT TESTED', live_provider: 'NOT TESTED', deployment: 'NOT PERFORMED' } } : { kind: 'no_approved_plan', statuses: { project_tests: 'BLOCKED', deployment: 'NOT PERFORMED' } }, verification: { central_directory: 'pass', per_entry_crc_and_size: 'pass', per_file_sha256_vs_workspace: 'pass', secrets_in_manifest: 'none_detected' }, notes: 'Deployment is NOT performed or implied. Tests listed elsewhere are separate evidence.' };
    const mjson = Buffer.from(JSON.stringify(manifest, null, 2)); if (hasSecretContent(mjson.toString())) throw e('verification_failed', 'Manifest contained credential-like content.', 500);
    // atomic, verified store: a failed put leaves previous artifacts untouched and no partial file visible
    const out = await this.store.put(owner, mission, { kind: 'output', name: archiveName, buf: zip, expectedSha256: zipSha, stage: 'release' }); const mf = await this.store.put(owner, mission, { kind: 'manifest', name: archiveName.replace(/\.zip$/, '.manifest.json'), buf: mjson, stage: 'release' });
    if (out.status !== 'stored' || mf.status !== 'stored') throw e('artifact_not_confirmed', 'Release artifacts are not yet confirmed as stored (an upload is still unconfirmed); nothing is reported as verified.', 409);
    return { archive: out, manifest: mf, summary: { filename: archiveName, sha256: zipSha, size: zip.length, entryCount: manifest.archive.entryCount, fileCount: included.length, excluded: excluded.length, status: 'verified' } };
  }
}
