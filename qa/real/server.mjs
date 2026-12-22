// Phase 3.5 real-bundle QA server: serves the REAL Vite `dist/` bundle and the REAL api/ handlers; only the upstream AI provider is mocked.
// Usage: npm run build && node qa/real/server.mjs   (port 4178). /__down?on=1 simulates an unavailable revocation READ path; on=2 also fails revocation WRITES (login rotation / logout); on=0 recovers.
import http from 'node:http'; import { readFileSync, existsSync } from 'node:fs'; import { createFixture } from './fixture.mjs'; import { STORAGE_QA, QA_TURSO_ENV, installStorageQa } from './storage-qa-support.mjs'; import { extname, join, resolve } from 'node:path';
if (process.env.VERCEL || process.env.VERCEL_ENV || process.env.VERCEL_PROJECT_ID) { console.error('Refusing to start: the QA server must not run in a Vercel environment (Production protection).'); process.exit(2); }
const PORT = Number(process.env.QA_PORT || 4178);
const ROOT = resolve(new URL('../../', import.meta.url).pathname); 
// Phase 3.7: fixture lives in the OS temp dir (outside the source tree) and is removed on exit/signals.
const fixture = createFixture({ projectRoot: ROOT }); for (const ev of ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP']) process.on(ev, () => { fixture.cleanup(); if (ev !== 'exit') process.exit(0); });
Object.assign(process.env, { APP_PASSWORD: 'qa-password-123', SESSION_SECRET: 'qa-secret-'.padEnd(40, 'x'), FREELLMAPI_BASE_URL: 'https://gateway.example/v1', FREELLMAPI_MODELS: 'demo-model,alt-model', FREELLMAPI_PRIORITY: '1', OMNIROUTE_BASE_URL: 'https://omni.example/v1', OMNIROUTE_API_KEY: 'qa-fake-key', OMNIROUTE_MODELS: 'omni-a,omni-b', OMNIROUTE_PRIORITY: '2', WORKSPACE_ROOTS: `proj=${fixture.root}`, LOGIN_FAILURE_DELAY_MS: '0', ...(STORAGE_QA ? QA_TURSO_ENV : {}) });
const H = {}; for (const n of ['core-task', 'core-action', 'auth-login', 'auth-status', 'auth-logout', 'models', 'chat', 'missions']) H[n] = (await import(`${ROOT}/api/${n}.js`)).default;
const { MissionStore: __MS } = await import(`${ROOT}/api/_lib/mission-store.js`); { const realLink = __MS.prototype.linkRun; __MS.prototype.linkRun = async function (...a) { if (globalThis.__QA_LINKFAIL) throw Object.assign(new Error('simulated mission-store failure'), { code: 'store_down' }); return realLink.apply(this, a); }; } // QA ONLY fault injection
const { getTaskStore } = await import(`${ROOT}/api/_lib/task-store.js`); const store = getTaskStore(); const SQA = STORAGE_QA ? await installStorageQa({ ROOT, store }) : null; const realIs = store.isSessionRevoked.bind(store); let down = 0; const realRevoke = store.revokeSession.bind(store); store.revokeSession = async (sid, exp) => { if (down >= 2) throw new Error('simulated revocation write outage'); return realRevoke(sid, exp); };
store.isSessionRevoked = async sid => { if (down >= 1) throw new Error('simulated revocation outage'); return realIs(sid); };
const GOOD = { planning: { objective: 'o', recommendation: 'r', verificationCriteria: ['v'] }, coding: { changes: [{ file: 'src/a.js', summary: 'tidy', diff: '' }], tests: ['t'] } };
// Scenario controls for the extended QA (Phase 3.7). Defaults reproduce the Phase 3.6 behaviour: catalogue 404 (-> labelled unverified allowlist), healthy upstream.
const ctl = { cat: {}, live: {}, failModels: new Set(), delay: 0, bad: false, log: [], skew: 0, run: 'ok', runLog: [], runCalls: 0 };
const realNow = Date.now; Date.now = () => realNow() + ctl.skew; // lets the browser QA test REAL server-side approval expiry without waiting 120 s
global.fetch = async (url, init) => {
  if (SQA) { const r = SQA.route(url, init); if (r) return r; }
  const u = new URL(String(url));
  if (u.pathname.endsWith('/models')) {
    const mode = ctl.cat[u.host] || '404';
    if (mode === 'live') return new Response(JSON.stringify({ data: (ctl.live[u.host] || []).map(id => ({ id })) }), { status: 200 });
    if (mode === 'empty') return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (mode === 'invalid') return new Response('<html>not json</html>', { status: 200 });
    if (mode === 'down') throw new TypeError('simulated network failure');
    return new Response('{}', { status: 404 });
  }
  const b = JSON.parse(init.body); ctl.log.push({ host: u.host, model: b.model });
  // ---- Phase 4.1.1 full-stack acceptance: controlled MOCK provider for the CORE run roles (planner/worker/reviewer). Not a real model. ----
  const sysText = String((b.messages || []).filter(m => m.role === 'system').map(m => m.content).join('\n') || b.messages?.[0]?.content || '');
  const role = /You are CORE, the planner/.test(sysText) ? 'planner' : /bounded implementation worker/.test(sysText) ? 'worker' : /independent code reviewer/.test(sysText) ? 'reviewer' : null;
  if (role) {
    const userText = String((b.messages || []).filter(m => m.role !== 'system').map(m => m.content).join('\n')); ctl.runCalls += 1; ctl.runLog.push({ role, model: b.model, host: u.host, n: ctl.runCalls });
    const reply = c => new Response(JSON.stringify({ choices: [{ message: { content: typeof c === 'string' ? c : JSON.stringify(c) } }], usage: { total_tokens: 100 } }), { status: 200 });
    if (ctl.run === 'down' || (ctl.run === 'down_once' && ctl.runCalls === 1)) throw new TypeError('simulated network failure (mock provider)');
    if (role === 'planner') return reply({ summary: 'Update a.js and add new.js', architecture: 'two small files', deliverables: ['src/a.js', 'src/new.js'], subtasks: [
      { id: 't1', title: 'Update a.js', objective: 'Set the exported constant a to 4242 in src/a.js.', tier: 'strong', scope: ['src/a.js'], contextPaths: ['src/b.js'], completionCriteria: ['a equals 4242'], constraints: ['no new dependencies'] },
      { id: 't2', title: 'Add new.js', objective: 'Create src/new.js exporting n = 7.', tier: 'economical', dependsOn: ['t1'], scope: ['src/new.js'], contextPaths: ['src/b.js'], completionCriteria: ['exports n'] }] });
    if (role === 'worker') {
      const id = /ALLOWED OUTPUT PATHS[^:]*:\s*src\/new\.js/.test(userText) ? 't2' : 't1';
      if (ctl.run === 'worker_bad') return reply('this is not valid JSON');
      if (ctl.run === 'worker_oob') return reply({ files: [{ path: 'package.json', content: '{"hacked":true}' }], notes: 'out of scope' });
      return reply(id === 't2' ? { files: [{ path: 'src/new.js', content: 'export const n = 7;\n' }], notes: 'ok' } : { files: [{ path: 'src/a.js', content: 'export const a = 4242;\n' }], notes: 'ok' });
    }
    const ids = ['t1', 't2'].filter(i => userText.includes(`SUBTASK ${i}`));
    return reply({ verdicts: ids.map(i => ctl.run === 'review_fail' ? { id: i, verdict: 'FAIL', issues: ['MOCK reviewer: criteria not met'] } : { id: i, verdict: 'PASS', issues: [] }), summary: 'mock review' });
  }

  if (ctl.delay) await new Promise((ok, no) => { const t = setTimeout(ok, ctl.delay); init.signal?.addEventListener('abort', () => { clearTimeout(t); no(Object.assign(new Error('aborted'), { name: 'AbortError' })); }); });
  if (ctl.failModels.has(b.model)) return new Response('{"error":"simulated provider failure"}', { status: 500 });
  const k = b.messages[0].content.includes('objective') ? 'planning' : 'coding';
  const content = ctl.bad ? 'this is not valid JSON' : JSON.stringify(GOOD[k]);
  return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 100 } }), { status: 200 });
};
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const chunks = []; for await (const c of req) chunks.push(c); const raw = Buffer.concat(chunks).toString();
  if (u.pathname === '/__ctl') { const q = u.searchParams; if (q.get('reset')) Object.assign(ctl, { cat: {}, live: {}, failModels: new Set(), delay: 0, bad: false, log: [], skew: 0, run: 'ok', runLog: [], runCalls: 0 }); if (q.get('cat')) { const [h, m, ...ids] = q.get('cat').split(','); ctl.cat[h] = m; ctl.live[h] = ids; } if (q.get('fail')) ctl.failModels = new Set(q.get('fail').split(',')); if (q.has('delay')) ctl.delay = Number(q.get('delay')); if (q.has('bad')) ctl.bad = q.get('bad') === '1'; if (q.has('skew')) ctl.skew = Number(q.get('skew')); if (q.has('clearlog')) ctl.log = []; if (q.has('run')) { ctl.run = q.get('run'); ctl.runCalls = 0; } if (q.has('clearrunlog')) ctl.runLog = []; if (q.has('linkfail')) globalThis.__QA_LINKFAIL = q.get('linkfail') === '1'; res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ log: ctl.log, runLog: ctl.runLog, run: ctl.run })); }
  if (u.pathname === '/__seed') { // QA ONLY: store a COMPLETED CORE task owned by the signed-in session (loopback fake credentials)
    const { requireSession } = await import(`${ROOT}/api/_lib/auth.js`); Object.assign(req, { query: {}, body: undefined }); Object.assign(res, { status(c) { res.statusCode = c; return res; }, json(d) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(d)); return res; } });
    const sid = await requireSession(req, res); if (!sid) return; const spec = JSON.parse(raw || '{}'); const t = { id: `task-qa-${Math.random().toString(36).slice(2, 10)}`, request: 'qa', category: 'coding', risk: 'low', agents: ['planning', 'coding'], plan: [], state: spec.state || 'completed', budget: {}, approvals: [], warnings: [], history: [], createdAt: Date.now(), explanation: 'qa', routing: { mode: 'auto', model: 'demo-model', providerId: 'qa' }, verification: [{ agent: 'core', status: 'PASS', detail: 'qa' }], results: [{ agent: 'coding', status: 'ok', value: { changes: spec.changes || [], tests: [] } }] };
    await store.a.putIfAbsent(`task:${t.id}`, { owner: sid, task: t }); res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ id: t.id })); }
  if (SQA && u.pathname.startsWith('/__st')) return SQA.handle(u, req, res).catch(e => { console.error(e); res.statusCode = 500; res.end(JSON.stringify({ error: String(e.message).slice(0, 200) })); });
  if (u.pathname === '/__down') { down = Number(u.searchParams.get('on')) || 0; return res.end(String(down)); }
  const m = /^\/api\/([a-z-]+)$/.exec(u.pathname);
  if (m) { const h = H[m[1]]; if (!h) { res.statusCode = 404; return res.end('{}'); } let body; try { body = raw ? JSON.parse(raw) : undefined; } catch { body = undefined; } const q = {}; u.searchParams.forEach((v, k) => { q[k] = v; });
    Object.assign(req, { body, query: q }); Object.assign(res, { status(c) { res.statusCode = c; return res; }, json(d) { if (SQA?.consumeDrop(body)) { res.socket.destroy(); return res; } res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(d)); return res; } });
    try { await h(req, res); } catch (e) { console.error(e); res.statusCode = 500; res.end('{}'); } return; }
  let f = join(ROOT, 'dist', u.pathname === '/' ? 'index.html' : u.pathname); if (!f.startsWith(join(ROOT, 'dist')) || !existsSync(f)) { res.statusCode = 404; return res.end('not found'); }
  res.setHeader('content-type', MIME[extname(f)] || 'application/octet-stream'); res.end(readFileSync(f));
}).listen(PORT, '127.0.0.1', () => console.log(`real-bundle QA server up on http://127.0.0.1:${PORT} (loopback only, fake credentials)`));
