// OWNER-RUN, OPT-IN live Turso check (Phase 4.2g). NOT run by `npm test`; NOT run by the assistant (no credentials are available to it).
// Free-only / non-destructive: uses ONE unique disposable key prefix `qa-live-<random>:` and deletes ONLY the keys it created.
// It never reads, lists or modifies real mission data (the adapter prefix isolates it) and never prints the token or the database URL.
//   TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... LIVE_TURSO_CONFIRM=I_UNDERSTAND node qa/live/turso-live-check.mjs
// Exit 0 = all checks passed against the real database; 1 = a check failed; 2 = not configured / not confirmed (nothing was contacted).
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TursoAdapter } from '../../api/_lib/turso-adapter.js';
import { ArtifactStore } from '../../api/_lib/artifact-store.js';

export async function runLiveCheck({ url, token, fetchImpl, runId = randomBytes(6).toString('hex') } = {}) {
  const prefix = `qa-live-${runId}:`; const a = new TursoAdapter({ url, token, prefix, ...(fetchImpl ? { fetchImpl } : {}) }); const checks = []; const created = [];
  const rec = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail: ok ? '' : String(detail).slice(0, 160) });
  const step = async (name, fn) => { try { const r = await fn(); rec(name, r === true || r === undefined ? true : r); } catch (e) { rec(name, false, `${e.code || e.name}: ${e.message}`.replace(token || '\u0000', '[redacted]')); } };
  try {
    await step('health reachable', async () => (await a.health()).reachable === true);
    await step('migrate is idempotent (twice)', async () => { await a.migrate(); await a.migrate(); return true; });
    await step('putIfAbsent creates, second call reports exists', async () => { const k = 'k1'; const r1 = await a.putIfAbsent(k, { n: 1 }); created.push(k); const r2 = await a.putIfAbsent(k, { n: 2 }); return r1.ok === true && r2.ok === false; });
    await step('get returns value+version', async () => { const r = await a.get('k1'); return r && r.value.n === 1 && Number.isInteger(r.version); });
    await step('compareAndSet succeeds with the right version, fails with a stale one', async () => { const r = await a.get('k1'); const ok = await a.compareAndSet('k1', r.version, { n: 3 }); const stale = await a.compareAndSet('k1', r.version, { n: 4 }); return ok.ok === true && stale.ok === false && (await a.get('k1')).value.n === 3; });
    await step('concurrent compareAndSet: exactly one winner', async () => { const r = await a.get('k1'); const res = await Promise.all([a.compareAndSet('k1', r.version, { n: 10 }), a.compareAndSet('k1', r.version, { n: 11 })]); return res.filter(x => x.ok).length === 1; });
    await step('list paginates in key order with a cursor (7 keys, page 3)', async () => { for (let i = 0; i < 7; i++) { const k = `p/${String(i).padStart(2, '0')}`; await a.putIfAbsent(k, { i }); created.push(k); } const seen = []; let after = ''; for (let g = 0; g < 10; g++) { const pg = await a.list('p/', 3, { after }); seen.push(...pg.map(r => r.key)); if (pg.length < 3) break; after = pg[pg.length - 1].key; } return seen.length === 7 && seen.join() === [...seen].sort().join() && (await a.count('p/')) === 7; });
    await step('prefix isolation: this run sees none of the production-prefix keys', async () => (await a.list('mission:', 5)).length === 0);
    await step('deleteIfVersion refuses a stale version, accepts the current one', async () => { const r = await a.get('k1'); const bad = await a.deleteIfVersion('k1', r.version + 99); const good = await a.deleteIfVersion('k1', r.version); return bad.ok === false && good.ok === true; });
    // Phase 4.2n: the ArtifactStore claim / reservation-ledger / fenced-commit algorithm against THIS adapter (real Turso when run live). Two independent store instances share the adapter; bytes are local temp files.
    // Everything lives under this run's key prefix and a temp directory; both are removed in `finally`.
    const tmp = mkdtempSync(join(tmpdir(), 'arai-live-art-')); const O = `qa-live-owner-${runId}`; const buf = (c, n = 40) => Buffer.from(c.repeat(n));
    const put = (s, m, name, b) => s.put(O, m, { kind: 'input', name, buf: b, contentType: 'application/octet-stream' });
    const mk = (m, limits, extra = {}) => [0, 1].map(() => new ArtifactStore(a, { root: tmp, limits, ...extra }));
    const liveRows = async m => (await a.list(`blob:${m}:`, 1000, { after: '' })).filter(r => !['deleted', 'failed'].includes(r.value.status));
    const ledgerMatches = async (s, m) => { const led = await s.usageLedger(m); const rows = await liveRows(m); return led.count === rows.length && led.bytes === rows.reduce((t, r) => t + r.value.size, 0); };
    const bins = () => { const o = []; const w = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const q = join(d, e.name); e.isDirectory() ? w(q) : o.push(q); } }; if (existsSync(tmp)) w(tmp); return o.filter(f => f.endsWith('.bin')); };
    await step('artifact: 6 concurrent 40 B uploads from 2 instances against a 100 B mission limit => exactly 2 stored, ledger == rows', async () => {
      const m = { id: `qa-live-q-${runId}`, owner: O }; const [s1, s2] = mk(m, { maxFileBytes: 1024, maxMissionBytes: 100, maxFilesPerMission: 50 });
      const r = await Promise.allSettled('abcdef'.split('').map((c, i) => put(i % 2 ? s1 : s2, m, `f${i}.txt`, buf(c)))); const ok = r.filter(x => x.status === 'fulfilled').length;
      return ok === 2 && (await liveRows(m.id)).length === 2 && await ledgerMatches(s1, m.id) ? true : `stored=${ok}`;
    });
    await step('artifact: 6 identical concurrent uploads from 2 instances => one canonical row', async () => {
      const m = { id: `qa-live-d-${runId}`, owner: O }; const [s1, s2] = mk(m, { maxFileBytes: 1024, maxMissionBytes: 4096, maxFilesPerMission: 10 });
      const r = await Promise.allSettled([0, 1, 2, 3, 4, 5].map(i => put(i % 2 ? s1 : s2, m, 'same.txt', buf('z')))); const ids = new Set(r.filter(x => x.status === 'fulfilled').map(x => x.value.blobId));
      return ids.size === 1 && (await liveRows(m.id)).length === 1 && await ledgerMatches(s1, m.id) ? true : `ids=${ids.size} rejected=${r.filter(x => x.status === 'rejected').map(x => x.reason?.code).join(',')}`;
    });
    await step('artifact: a taken-over stale worker cannot publish a row or leave bytes (fenced commit)', async () => {
      const m = { id: `qa-live-f-${runId}`, owner: O }; let t = Date.now(); const now = () => t; const limits = { maxFileBytes: 1024, maxMissionBytes: 4096, maxFilesPerMission: 10 };
      const sA = new ArtifactStore(a, { root: tmp, limits, now, claimTtlMs: 600_000 }); const sB = new ArtifactStore(a, { root: tmp, limits, now, claimTtlMs: 600_000 });
      let release; const gate = new Promise(r => { release = r; }); let parked; const arrived = new Promise(r => { parked = r; }); sA.hooks.at = async p => { if (p === 'beforeFence') { parked(); await gate; } };
      const A = put(sA, m, 'same.txt', buf('x')).then(v => ({ v }), e => ({ e })); const first = await Promise.race([arrived.then(() => 'parked'), A.then(() => 'finished')]); if (first !== 'parked') return `worker A ended before the barrier: ${(await A).e?.code || 'no error'}`; t += 700_000; const B = await put(sB, m, 'same.txt', buf('x')); release(); const ra = await A;
      const rows = await liveRows(m.id); return rows.length === 1 && rows[0].value.blobId === B.blobId && (ra.v ? ra.v.blobId === B.blobId : true) && bins().filter(f => f.includes(m.id)).length === 1 && await ledgerMatches(sB, m.id) ? true : `rows=${rows.length}`;
    });
    await step('artifact: reconcile that scanned before a concurrent upload does not erase that reservation', async () => {
      const m = { id: `qa-live-r-${runId}`, owner: O }; const limits = { maxFileBytes: 1024, maxMissionBytes: 4096, maxFilesPerMission: 2 }; const [s1, s2] = mk(m, limits); await put(s1, m, 'a.txt', buf('a'));
      let release; const gate = new Promise(r => { release = r; }); let parked; const arrived = new Promise(r => { parked = r; }); s2.hooks.at = async p => { if (p === 'afterRowsScan') { parked(); await gate; } };
      const rec2 = s2.reconcile(O, m.id).then(v => ({ v }), e => ({ e })); const first = await Promise.race([arrived.then(() => 'parked'), rec2.then(() => 'finished')]); if (first !== 'parked') return `reconcile ended before the barrier: ${(await rec2).e?.code || 'no error'}`; await put(s1, m, 'b.txt', buf('b')); release(); await rec2;
      let third = null; try { await put(s1, m, 'c.txt', buf('c')); } catch (e) { third = e.code; }
      return (await s1.usageLedger(m.id)).count === 2 && third === 'mission_file_quota' && await ledgerMatches(s1, m.id) ? true : `count=${(await s1.usageLedger(m.id)).count} third=${third}`;
    });
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* temp only */ }
  } finally {
    // artifact keys (blob:/blobclaim:/blobusage:) were created under THIS run's adapter prefix only; list-and-delete is scoped to that prefix by the adapter itself
    try { for (const pre of ['blob:', 'blobclaim:', 'blobusage:']) for (;;) { const rows = await a.list(pre, 200, { after: '' }); if (!rows.length) break; for (const r of rows) await a.deleteIfVersion(r.key, r.version); } } catch { /* best-effort; the final count check below reports leftovers */ }
    for (const k of created) { try { const r = await a.get(k); if (r) await a.deleteIfVersion(k, r.version); } catch { /* cleanup is best-effort and limited to keys created by this run */ } }
    try { const left = await a.count(''); rec('cleanup: no keys left under this run prefix', left === 0, `${left} left`); } catch (e) { rec('cleanup: no keys left under this run prefix', false, e.code || e.name); }
  }
  return { prefix, passed: checks.filter(c => c.ok).length, failed: checks.filter(c => !c.ok).length, checks };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const { TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: token, LIVE_TURSO_CONFIRM } = process.env;
  if (!url || !token || LIVE_TURSO_CONFIRM !== 'I_UNDERSTAND') { console.error('NOT RUN: set TURSO_DATABASE_URL, TURSO_AUTH_TOKEN and LIVE_TURSO_CONFIRM=I_UNDERSTAND. Nothing was contacted.'); process.exit(2); }
  const r = await runLiveCheck({ url, token }); for (const c of r.checks) console.log(c.ok ? 'PASS' : 'FAIL', c.name, c.detail); console.log(`${r.passed} passed, ${r.failed} failed (prefix ${r.prefix})`); process.exit(r.failed ? 1 : 0);
}
