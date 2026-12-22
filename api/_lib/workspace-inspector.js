// Bounded READ-ONLY project workspace inspector (Phase 3.2 first real tool).
// Capabilities: list, read one text file, literal-text search. Nothing else: no writes, deletes, shell, network, uploads.
// Workspaces are OWNER-configured server-side: WORKSPACE_ROOTS="id=/abs/path;other=/abs/path2". Unset => tool unavailable.
import { open, lstat, readdir, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { sep, resolve, extname } from 'node:path';
import { redactSecrets } from '../../src/lib/agents/guardian.js';

export const LIMITS = Object.freeze({ readBytes: 65536, returnChars: 20000, listEntries: 200, listDepth: 3, searchFiles: 300, searchBytes: 2 * 1024 * 1024, searchMatches: 50, queryMin: 3, queryMax: 100, pathMax: 300, lineChars: 240 });
export const TEXT_EXT = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.json', '.md', '.txt', '.css', '.html', '.yml', '.yaml', '.toml', '.py', '.sql', '.csv', '.svg']);
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage']);
const SECRET_NAME = /^(id_rsa|id_ed25519|credentials|secrets?|\.?npmrc|\.?netrc|\.?pypirc)/i;
const SECRET_EXT = /\.(pem|key|p12|pfx|crt|cer|keystore|jks|kdbx)$/i;
const err = (code, message) => Object.assign(new Error(message), { code });

export function parseWorkspaceRoots(value = process.env.WORKSPACE_ROOTS) {
  const out = new Map();
  for (const part of String(value || '').split(';')) {
    const m = /^\s*([a-z0-9_-]{1,32})\s*=\s*(\/.+|[A-Za-z]:[\\/].+)\s*$/i.exec(part);
    if (m) out.set(m[1].toLowerCase(), resolve(m[2]));
  }
  return out;
}
export const configuredWorkspaces = env => [...parseWorkspaceRoots(env?.WORKSPACE_ROOTS ?? process.env.WORKSPACE_ROOTS).keys()];

/** Lexical validation only (no filesystem). Returns normalised POSIX-style relative segments. */
export function normalizeRelPath(p, { allowEmpty = false } = {}) {
  if (p === undefined || p === null || p === '') { if (allowEmpty) return { segments: [] }; return { error: 'path_required' }; }
  if (typeof p !== 'string' || p.length > LIMITS.pathMax || p.includes('\0')) return { error: 'invalid_path' };
  if (p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:/.test(p) || p.includes('\\')) return { error: 'absolute_or_backslash_path' };
  const segments = p.split('/').filter(s => s !== '' && s !== '.');
  if (segments.some(s => s === '..')) return { error: 'path_traversal' };
  for (const s of segments) {
    if (s.startsWith('.')) return { error: 'hidden_path_denied' };
    if (SECRET_NAME.test(s) || SECRET_EXT.test(s)) return { error: 'secret_file_denied' };
    if (/[\u0000-\u001f]/.test(s)) return { error: 'invalid_path' };
  }
  if (segments.some(s => SKIP_DIRS.has(s))) return { error: 'directory_not_inspectable' };
  return { segments };
}

export function validateToolArgs(toolId, args) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : null;
  if (!a) return { error: 'invalid_arguments' };
  const known = { 'workspace.list': ['workspace', 'path', 'recursive'], 'workspace.read_file': ['workspace', 'path'], 'workspace.search': ['workspace', 'query', 'path'] }[toolId];
  if (!known) return { error: 'unknown_tool' };
  if (Object.keys(a).some(k => !known.includes(k))) return { error: 'unexpected_argument' };
  if (typeof a.workspace !== 'string' || !/^[a-z0-9_-]{1,32}$/i.test(a.workspace)) return { error: 'invalid_workspace' };
  const n = normalizeRelPath(a.path, { allowEmpty: toolId !== 'workspace.read_file' });
  if (n.error) return { error: n.error };
  const value = { workspace: a.workspace.toLowerCase(), path: n.segments.join('/') };
  if (toolId === 'workspace.list') value.recursive = a.recursive === true;
  if (toolId === 'workspace.search') {
    if (typeof a.query !== 'string' || a.query.length < LIMITS.queryMin || a.query.length > LIMITS.queryMax || /[\u0000-\u001f]/.test(a.query)) return { error: 'invalid_query' };
    value.query = a.query;
  }
  if (toolId === 'workspace.read_file' && !TEXT_EXT.has(extname(value.path).toLowerCase())) return { error: 'extension_not_allowed' };
  return { value };
}

async function resolveRoot(workspaceId, env) {
  const roots = parseWorkspaceRoots(env?.WORKSPACE_ROOTS ?? process.env.WORKSPACE_ROOTS);
  const root = roots.get(workspaceId);
  if (!root) throw err('workspace_not_configured', 'That workspace is not configured.');
  try { return await realpath(root); } catch { throw err('workspace_unavailable', 'Workspace directory is not accessible.'); }
}
/** Walk each segment with lstat: any symlink is rejected; final real path must stay under the canonical root. */
async function safeResolve(root, segments) {
  let cur = root;
  for (const s of segments) {
    cur = cur + sep + s;
    let st; try { st = await lstat(cur); } catch { throw err('not_found', 'Path not found.'); }
    if (st.isSymbolicLink()) throw err('symlink_denied', 'Symbolic links are not followed.');
  }
  const real = await realpath(cur).catch(() => { throw err('not_found', 'Path not found.'); });
  if (real !== root && !real.startsWith(root + sep)) throw err('outside_workspace', 'Path resolves outside the workspace.');
  return real;
}
const checkAbort = signal => { if (signal?.aborted) throw err('cancelled', 'Tool call cancelled.'); };
const visible = (name, isDir) => !name.startsWith('.') && !SECRET_NAME.test(name) && !SECRET_EXT.test(name) && !(isDir && SKIP_DIRS.has(name));

async function readTextFile(real, { maxBytes }) {
  const fh = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw err('not_a_file', 'Not a regular file.');
    if (st.nlink > 1) throw err('hardlink_denied', 'Hard-linked files are not read.');
    if (st.size > maxBytes) throw err('file_too_large', `File exceeds the ${maxBytes}-byte limit.`);
    const buf = Buffer.alloc(Math.min(st.size, maxBytes)); const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const slice = buf.subarray(0, bytesRead);
    if (slice.subarray(0, 4096).includes(0)) throw err('binary_file', 'Binary files are not supported.');
    return { text: slice.toString('utf8'), size: st.size };
  } finally { await fh.close(); }
}

export async function inspectWorkspace(toolId, rawArgs, { env = process.env, signal } = {}) {
  const v = validateToolArgs(toolId, rawArgs); if (v.error) throw err(v.error, `Invalid arguments: ${v.error}`);
  const a = v.value; checkAbort(signal);
  const root = await resolveRoot(a.workspace, env);
  const segs = a.path ? a.path.split('/') : [];
  const real = await safeResolve(root, segs); checkAbort(signal);

  if (toolId === 'workspace.read_file') {
    const { text, size } = await readTextFile(real, { maxBytes: LIMITS.readBytes });
    const clipped = text.length > LIMITS.returnChars;
    return { tool: toolId, workspace: a.workspace, path: a.path, bytes: size, truncated: clipped, content: redactSecrets(text.slice(0, LIMITS.returnChars)), untrusted: true };
  }
  if (toolId === 'workspace.list') {
    const entries = []; let truncated = false;
    const walk = async (dir, rel, depth) => {
      checkAbort(signal);
      const names = (await readdir(dir, { withFileTypes: true })).sort((x, y) => x.name.localeCompare(y.name));
      for (const d of names) {
        if (entries.length >= LIMITS.listEntries) { truncated = true; return; }
        if (d.isSymbolicLink() || !visible(d.name, d.isDirectory())) continue;
        const r = rel ? `${rel}/${d.name}` : d.name;
        if (d.isDirectory()) { entries.push({ path: r, type: 'dir' }); if (a.recursive && depth < LIMITS.listDepth) await walk(dir + sep + d.name, r, depth + 1); }
        else if (d.isFile()) entries.push({ path: r, type: 'file', readable: TEXT_EXT.has(extname(d.name).toLowerCase()) });
      }
    };
    const st = await lstat(real); if (!st.isDirectory()) throw err('not_a_directory', 'Not a directory.');
    await walk(real, a.path, 0);
    return { tool: toolId, workspace: a.workspace, path: a.path, entries, truncated };
  }
  // search: literal, case-insensitive substring. No regex => no ReDoS. Bounded files, bytes and matches.
  const needle = a.query.toLowerCase(); const matches = []; let files = 0, bytes = 0, truncated = false;
  const scan = async (dir, rel, depth) => {
    for (const d of (await readdir(dir, { withFileTypes: true })).sort((x, y) => x.name.localeCompare(y.name))) {
      checkAbort(signal);
      if (matches.length >= LIMITS.searchMatches || files >= LIMITS.searchFiles || bytes >= LIMITS.searchBytes) { truncated = true; return; }
      if (d.isSymbolicLink() || !visible(d.name, d.isDirectory())) continue;
      const r = rel ? `${rel}/${d.name}` : d.name; const full = dir + sep + d.name;
      if (d.isDirectory()) { if (depth < 6) await scan(full, r, depth + 1); continue; }
      if (!d.isFile() || !TEXT_EXT.has(extname(d.name).toLowerCase())) continue;
      let t; try { t = await readTextFile(full, { maxBytes: LIMITS.readBytes }); } catch { continue; }
      files++; bytes += t.size;
      const lines = t.text.split('\n');
      for (let i = 0; i < lines.length && matches.length < LIMITS.searchMatches; i++) if (lines[i].toLowerCase().includes(needle)) matches.push({ path: r, line: i + 1, text: redactSecrets(lines[i].slice(0, LIMITS.lineChars)) });
    }
  };
  const st = await lstat(real);
  if (st.isDirectory()) await scan(real, a.path, 0);
  else { const t = await readTextFile(real, { maxBytes: LIMITS.readBytes }); files = 1; t.text.split('\n').forEach((l, i) => { if (matches.length < LIMITS.searchMatches && l.toLowerCase().includes(needle)) matches.push({ path: a.path, line: i + 1, text: redactSecrets(l.slice(0, LIMITS.lineChars)) }); }); }
  return { tool: toolId, workspace: a.workspace, query: a.query, matches, filesScanned: files, truncated, untrusted: true };
}
