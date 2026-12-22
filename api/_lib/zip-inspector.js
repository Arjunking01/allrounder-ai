// Secure, IN-MEMORY ZIP inspector (Phase D). Reads the central directory only; never extracts to disk, never executes anything.
// Because nothing is written to the filesystem, path traversal / symlink-following on disk cannot occur; unsafe names are still REPORTED and rejected.
// Not supported (rejected, never guessed): ZIP64, encryption, multi-disk, methods other than stored/deflate.
import { createHash } from 'node:crypto';
import * as zlib from 'node:zlib';
const { inflateRawSync } = zlib;
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); t[i] = c >>> 0; } return t; })();
const crc32 = typeof zlib.crc32 === 'function' ? zlib.crc32 : (buf, init = 0) => { const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf); let c = (init ^ 0xffffffff) >>> 0; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export const DEFAULT_LIMITS = { maxArchiveBytes: 25 * 1024 * 1024, maxEntries: 2000, maxTotalExpanded: 200 * 1024 * 1024, maxEntryExpanded: 25 * 1024 * 1024, maxRatio: 100, maxNameLen: 240, maxScanBytes: 2 * 1024 * 1024, maxScanPerFile: 256 * 1024, maxScanFiles: 40 };
const NESTED = /\.(zip|jar|war|apk|tar|tgz|gz|bz2|xz|7z|rar)$/i;
const SENSITIVE_NAME = /(^|\/)(\.env(\..*)?|\.npmrc|\.pypirc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)|[^/]*\.(pem|key|p12|pfx|jks)|credentials(\.json)?|secrets?\.(json|ya?ml|txt)|\.aws\/.*|\.ssh\/.*|service[-_]?account.*\.json)$/i;
const SECRET_CONTENT = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bsk-[A-Za-z0-9_-]{20,}/, /\bAIza[0-9A-Za-z_-]{30,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bgh[pousr]_[A-Za-z0-9]{30,}/, /\bBearer\s+[A-Za-z0-9._-]{24,}/];
const err = (code, message) => Object.assign(new Error(message), { code });
/** Name policy. Returns { ok, name?, reason? }. Backslashes, drive letters, absolute paths, "..", encoded traversal, NUL/control chars are all rejected. */
export function checkEntryName(raw, maxLen = DEFAULT_LIMITS.maxNameLen) {
  if (typeof raw !== 'string' || !raw) return { ok: false, reason: 'empty_name' };
  if (raw.length > maxLen) return { ok: false, reason: 'name_too_long' };
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, reason: 'control_character' };
  if (raw.includes('\\')) return { ok: false, reason: 'backslash' };
  let decoded = raw; try { for (let i = 0; i < 3 && /%[0-9a-f]{2}/i.test(decoded); i++) decoded = decodeURIComponent(decoded); } catch { return { ok: false, reason: 'bad_encoding' }; }
  if (decoded !== raw && (/(^|\/)\.\.(\/|$)/.test(decoded) || decoded.includes('\\') || decoded.startsWith('/'))) return { ok: false, reason: 'encoded_traversal' };
  if (raw.startsWith('/')) return { ok: false, reason: 'absolute_path' };
  if (/^[A-Za-z]:/.test(raw)) return { ok: false, reason: 'drive_path' };
  const segs = raw.replace(/\/$/, '').split('/'); if (segs.some(s => s === '..')) return { ok: false, reason: 'path_traversal' };
  if (segs.some(s => s === '' || s === '.')) return { ok: false, reason: 'non_normalised_path' };
  return { ok: true, name: segs.join('/') };
}
function findEocd(buf) { const min = Math.max(0, buf.length - 65557); for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === 0x06054b50) return i; return -1; }
/** Inspect an archive buffer. Never throws for hostile archives: returns { ok:false, errors:[{code}] } or a manifest with rejected entries. */
export function inspectZip(buf, limits = {}) {
  const L = { ...DEFAULT_LIMITS, ...limits }; const sha256 = createHash('sha256').update(buf).digest('hex');
  const base = { sha256, size: buf.length, entryCount: 0, entries: [], rejected: [], nested: [], sensitive: [], totals: { declaredExpanded: 0, compressed: 0 } };
  const fail = (code, message) => ({ ok: false, errors: [{ code, message }], manifest: base });
  if (!Buffer.isBuffer(buf)) return fail('not_a_buffer', 'Input must be a Buffer.');
  if (buf.length > L.maxArchiveBytes) return fail('archive_too_large', `Archive exceeds ${L.maxArchiveBytes} bytes.`);
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50 && buf.readUInt32LE(0) !== 0x06054b50) return fail('not_a_zip', 'Missing ZIP signature.');
  const e = findEocd(buf); if (e < 0) return fail('no_central_directory', 'End of central directory not found (truncated or not a ZIP).');
  const disk = buf.readUInt16LE(e + 4), cdDisk = buf.readUInt16LE(e + 6), total = buf.readUInt16LE(e + 10), cdSize = buf.readUInt32LE(e + 12), cdOff = buf.readUInt32LE(e + 16);
  if (disk || cdDisk) return fail('multi_disk', 'Multi-disk archives are not supported.');
  if (total === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) return fail('zip64_unsupported', 'ZIP64 archives are not supported.');
  if (total > L.maxEntries) return fail('too_many_entries', `Archive has ${total} entries (limit ${L.maxEntries}).`);
  if (cdOff + cdSize > e || cdOff > buf.length) return fail('corrupt_central_directory', 'Central directory is out of bounds.');
  const seen = new Map(); let p = cdOff, totalExpanded = 0;
  for (let i = 0; i < total; i++) {
    if (p + 46 > cdOff + cdSize || buf.readUInt32LE(p) !== 0x02014b50) return { ok: false, errors: [{ code: 'corrupt_central_directory', message: `Bad central header #${i}.` }], manifest: base };
    const madeBy = buf.readUInt16LE(p + 4), flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), comp = buf.readUInt32LE(p + 20), uncomp = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), ext = buf.readUInt32LE(p + 38), off = buf.readUInt32LE(p + 42);
    if (p + 46 + nl + xl + cl > cdOff + cdSize) return { ok: false, errors: [{ code: 'corrupt_central_directory', message: `Header #${i} overruns the directory.` }], manifest: base };
    const rawName = buf.subarray(p + 46, p + 46 + nl).toString('utf8'); p += 46 + nl + xl + cl;
    const rec = { name: rawName, method, compressedSize: comp, uncompressedSize: uncomp, crc32: crc, offset: off, type: 'file' }; const reject = reason => { base.rejected.push({ name: rawName.slice(0, 120), reason }); };
    const nm = checkEntryName(rawName, L.maxNameLen); if (!nm.ok) { reject(nm.reason); continue; }
    rec.name = nm.name; const host = madeBy >> 8, mode = host === 3 ? (ext >>> 16) & 0o170000 : 0;
    if (mode === 0o120000) { reject('symlink'); continue; } if ([0o010000, 0o020000, 0o060000, 0o140000].includes(mode)) { reject('special_file'); continue; }
    if (flags & 1) { reject('encrypted'); continue; } if (method !== 0 && method !== 8) { reject('unsupported_compression'); continue; }
    const key = nm.name.normalize('NFC').toLowerCase().replace(/\/$/, ''); if (seen.has(key)) { reject('duplicate_path'); continue; } seen.set(key, true);
    if (rawName.endsWith('/') || mode === 0o040000) { rec.type = 'directory'; base.entries.push(rec); continue; }
    if (uncomp > L.maxEntryExpanded) { reject('entry_too_large'); continue; }
    if ((comp === 0 && uncomp > 0) || (comp > 0 && uncomp / comp > L.maxRatio && uncomp > 1024)) { reject('compression_ratio'); continue; }
    if (off + 30 > e) { reject('bad_local_offset'); continue; }
    totalExpanded += uncomp; if (totalExpanded > L.maxTotalExpanded) return { ok: false, errors: [{ code: 'total_expanded_too_large', message: `Declared expanded size exceeds ${L.maxTotalExpanded} bytes.` }], manifest: { ...base, totals: { declaredExpanded: totalExpanded, compressed: base.totals.compressed } } };
    base.totals.compressed += comp; rec.nested = NESTED.test(nm.name); rec.sensitiveName = SENSITIVE_NAME.test(nm.name);
    if (rec.nested) base.nested.push({ name: nm.name, action: 'not_opened', reason: 'nested archives are never unpacked (depth 0)' }); if (rec.sensitiveName) base.sensitive.push({ name: nm.name, reason: 'sensitive_filename', action: 'excluded_from_model_handoff' });
    base.entries.push(rec);
  }
  base.entryCount = base.entries.length; base.totals.declaredExpanded = totalExpanded; return { ok: true, errors: [], manifest: base };
}
/** Decompress ONE entry with hard output caps and verify size + CRC. Never writes to disk. */
export function readEntry(buf, entry, { maxBytes = DEFAULT_LIMITS.maxScanPerFile } = {}) {
  if (entry.type !== 'file') throw err('not_a_file', 'Not a regular file.');
  if (entry.uncompressedSize > maxBytes) throw err('too_large_to_read', 'Entry exceeds the read limit.');
  const o = entry.offset; if (o + 30 > buf.length || buf.readUInt32LE(o) !== 0x04034b50) throw err('bad_local_header', 'Local header missing or corrupt.');
  const start = o + 30 + buf.readUInt16LE(o + 26) + buf.readUInt16LE(o + 28), end = start + entry.compressedSize; if (end > buf.length) throw err('truncated', 'Entry data is truncated.');
  const raw = buf.subarray(start, end); let out;
  try { out = entry.method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: entry.uncompressedSize + 1 }); } catch (e) { throw err(/maxOutputLength|larger than/i.test(String(e.message)) ? 'size_mismatch' : 'corrupt_data', 'Entry data could not be decompressed within its declared size.'); }
  if (out.length !== entry.uncompressedSize) throw err('size_mismatch', 'Decompressed size differs from the declared size.');
  if (crc32(out) >>> 0 !== entry.crc32 >>> 0) throw err('crc_mismatch', 'CRC-32 mismatch.');
  return out;
}
const looksText = b => !b.subarray(0, 2048).includes(0);
/** Bounded content scan: flags files containing credential-like content (never logs the secret) and builds a safe project overview. */
export function scanArchive(buf, manifest, limits = {}) {
  const L = { ...DEFAULT_LIMITS, ...limits }; let budget = L.maxScanBytes, files = 0; const flagged = [], readErrors = []; let pkg = null;
  const names = new Set(manifest.entries.filter(e => e.type === 'file').map(e => e.name));
  const priority = e => (/^package\.json$/.test(e.name) ? 0 : e.sensitiveName ? 1 : /\.(env|json|ya?ml|txt|md|js|jsx|ts|tsx|py|cfg|ini|toml)$/i.test(e.name) ? 2 : 9);
  for (const en of [...manifest.entries].filter(e => e.type === 'file' && !e.nested).sort((a, b) => priority(a) - priority(b))) {
    if (files >= L.maxScanFiles || budget <= 0 || priority(en) > 2) break; if (en.uncompressedSize > Math.min(L.maxScanPerFile, budget)) continue;
    try { const data = readEntry(buf, en, { maxBytes: Math.min(L.maxScanPerFile, budget) }); budget -= data.length; files++; if (!looksText(data)) continue; const txt = data.toString('utf8');
      if (SECRET_CONTENT.some(r => r.test(txt))) flagged.push({ name: en.name, reason: 'credential_like_content', action: 'excluded_from_model_handoff' });
      if (en.name === 'package.json') { try { pkg = JSON.parse(txt); } catch { readErrors.push({ name: en.name, code: 'invalid_json' }); } }
    } catch (e) { readErrors.push({ name: en.name, code: e.code || 'read_error' }); }
  }
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  const overview = { language: names.has('package.json') ? 'JavaScript/TypeScript' : [...names].some(n => n.endsWith('.py')) ? 'Python' : 'unknown', framework: deps.next ? 'Next.js' : deps.react ? (deps.vite ? 'React + Vite' : 'React') : deps.vue ? 'Vue' : null, packageManager: names.has('pnpm-lock.yaml') ? 'pnpm' : names.has('yarn.lock') ? 'yarn' : names.has('package-lock.json') ? 'npm' : null,
    scripts: pkg?.scripts ? Object.keys(pkg.scripts).slice(0, 20) : [], dependencyCount: Object.keys(deps).length, hasTests: [...names].some(n => /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[jt]sx?$/.test(n)), hasEnvExample: names.has('.env.example'), docs: [...names].filter(n => /^(README|docs\/)/i.test(n)).slice(0, 10), note: 'Static inspection only. No code from the archive was executed.' };
  return { flagged, readErrors, overview, scannedFiles: files, scannedBytes: L.maxScanBytes - budget };
}
