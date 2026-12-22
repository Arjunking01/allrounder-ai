// SUPPLEMENTARY Storage-panel browser smoke harness (Phase 4.2f). NOT the production build: the UI is bundled with esbuild + whatever React is installed (see run.mjs),
// but it talks to the REAL api/missions.js handler, real auth/session code, real store-backup.js. Storage backend is MOCKED (MemoryAdapter + fault injector). Test-only /__ctl endpoint.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TaskStore, setTaskStoreForTests } from '../../api/_lib/task-store.js';
import { StorageGuard, guardAdapter } from '../../api/_lib/storage-guard.js';
import { importMetadata, checksumRecords, EXPORT_SCHEMA, EXPORT_VERSION } from '../../api/_lib/store-backup.js';
import { setSession, getSessionId } from '../../api/_lib/auth.js';
import { FaultAdapter } from '../../test-support/fault-adapter.js';
import missions from '../../api/missions.js';
process.env.SESSION_SECRET = 'smoke-secret';
const here = dirname(fileURLToPath(import.meta.url)); const dist = process.argv[2]; const port = Number(process.argv[3] || 4173);
let fa, guard; const reset = () => { fa = new FaultAdapter(); guard = new StorageGuard({ probeCooldownMs: 100 }); setTaskStoreForTests(new TaskStore(guardAdapter(fa, guard))); }; reset();
const bundle = (owner, n = 3) => { const rs = Array.from({ length: n }, (_, i) => ({ key: `notif:${owner}:n${i + 1}`, value: { owner, id: `n${i + 1}`, event: 'completed', at: 1765000000000 + i, readAt: null, severity: 'success', title: 't', body: 'b', i, note: 'VALUE-MUST-NEVER-LEAK' }, version: 1 })); return { schema: EXPORT_SCHEMA, schemaVersion: EXPORT_VERSION, owner, count: n, sha256: checksumRecords(rs), records: rs }; };
const body = req => new Promise(r => { let d = ''; req.on('data', c => d += c); req.on('end', () => r(d)); });
const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const send = (c, t, h = {}) => { res.writeHead(c, h); res.end(t); };
  try {
    if (u.pathname === '/') { const fake = { headers: {}, setHeader(n, v) { this.headers[n] = v; } }; const had = getSessionId({ headers: { cookie: req.headers.cookie } }); if (!had) setSession(fake); return send(200, await readFile(join(here, 'index.html')), { 'content-type': 'text/html', ...(had ? {} : { 'set-cookie': fake.headers['Set-Cookie'] }) }); } // keep the same session across reloads
    if (u.pathname === '/__ctl') { const b = JSON.parse(await body(req) || '{}'); const owner = getSessionId({ headers: { cookie: req.headers.cookie } });
      if (b.reset) reset(); if (b.seed) { let n = 0; await importMetadata(fa.base, owner, bundle(owner, 3), { hooks: { now: () => Date.now() - 3_600_000, at: async p => { if (p === 'after_mutation' && ++n === 2) throw Object.assign(new Error('x'), { simulatedCrash: true }); } } }).catch(() => {}); }
      if (b.block) fa.block(b.block.code, b.block.ops, b.block.key ? new RegExp(b.block.key) : null, b.block.opts || {}); if (b.clear) fa.clear(); return send(200, '{"ok":true}', { 'content-type': 'application/json' }); }
    if (u.pathname === '/api/missions') { const raw = await body(req); const rq = Object.assign(new (await import('node:events')).EventEmitter(), { method: req.method, headers: req.headers, query: Object.fromEntries(u.searchParams), body: raw ? JSON.parse(raw) : undefined });
      const rs = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { send(this.statusCode, JSON.stringify(d), { 'content-type': 'application/json' }); return this; }, setHeader() {} }; return await missions(rq, rs); }
    const f = join(dist, u.pathname === '/style.css' ? '../../../../src/style.css' : u.pathname); const t = await readFile(f); return send(200, t, { 'content-type': MIME[f.slice(f.lastIndexOf('.'))] || 'application/octet-stream' });
  } catch (e) { send(500, JSON.stringify({ error: String(e.message).slice(0, 120) })); }
}).listen(port, () => console.log('ready', port));
