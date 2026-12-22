// Phase 3.5 — reaper takeover safety (no .reap guard; identity-verified rename). REAL files, processes and elapsed time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile, mkdir, utimes, readFile, rename } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { FileAdapter } from '../api/_lib/task-store.js';

const CHILD = new URL('../test-support/fa-child.mjs', import.meta.url).pathname;
const tmp = () => mkdtemp(join(tmpdir(), 'arai-fa35-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lockPath = (dir, key) => join(dir, createHash('sha256').update(key).digest('hex') + '.json.lock');
async function plantStaleLock(dir, key, ageMs = 20000) { const l = lockPath(dir, key); await mkdir(l, { recursive: true }); await writeFile(join(l, 'owner.json'), JSON.stringify({ token: 'dead-owner-token', pid: 1, host: 'some-other-host', at: Date.now() - ageMs })); const t = new Date(Date.now() - ageMs); await utimes(l, t, t); return l; }
function child(dir, mode, tag) { const p = spawn(process.execPath, [CHILD, dir, mode, '0', tag]); let out = ''; let err = ''; const waiters = [];
  p.stdout.on('data', d => { out += d; for (const w of [...waiters]) if (out.includes(w.s)) { waiters.splice(waiters.indexOf(w), 1); w.r(); } }); p.stderr.on('data', d => (err += d));
  return { pid: p.pid, paused: () => (out.includes('PAUSED') ? Promise.resolve() : new Promise(r => waiters.push({ s: 'PAUSED', r }))), result: () => new Promise((res, rej) => p.on('close', c => (c === 0 ? res(JSON.parse(out.trim().split('\n').pop())) : rej(new Error(`child exit ${c}: ${err}`))))) }; }

test('3.5 reaper: a reaper paused after deciding "stale" cannot evict the LIVE lock that replaced it (real processes)', { timeout: 40000 }, async () => {
  const dir = await tmp(); await plantStaleLock(dir, 'k'); const sentinel = join(dir, 'go');
  const r = child(dir, 'reap-pause', sentinel); await r.paused();            // reaper R decided the planted lock is stale, now frozen > the old guard timeout window
  await sleep(3500);                                                         // longer than staleMs: the old design would have let others delete a reaper's guard by now
  const b = new FileAdapter(dir, { heartbeatMs: 100, staleMs: 3000, acquireTimeoutMs: 20000 });
  let enteredAt = 0; b.beforeCommit = async () => { enteredAt = Date.now(); writeFileSync(sentinel, 'go'); await sleep(1500); }; // release R while B is INSIDE its critical section
  const rb = await b.putIfAbsent('k', { who: 'B' });
  assert.equal(rb.ok, true, 'B (live holder) must commit; the resumed reaper must not have evicted it'); assert.ok(enteredAt > 0);
  const rr = await r.result(); assert.equal(rr.ok, false, 'the resumed reaper then finds B\'s value and loses');
  assert.equal((await b.get('k')).value.who, 'B'); assert.deepEqual((await readdir(dir)).filter(n => n.includes('.lock')), []);
  await rm(dir, { recursive: true, force: true });
});
test('3.5 reaper: two reapers paused at the same decision point, released together => exactly one takeover/one writer', { timeout: 40000 }, async () => {
  const dir = await tmp(); await plantStaleLock(dir, 'k'); const sentinel = join(dir, 'go');
  const r1 = child(dir, 'reap-pause', sentinel); const r2 = child(dir, 'reap-pause', sentinel); await Promise.all([r1.paused(), r2.paused()]);
  writeFileSync(sentinel, 'go'); const [a, b] = await Promise.all([r1.result(), r2.result()]);
  assert.equal([a, b].filter(x => x.ok).length, 1, 'exactly one writer wins'); assert.ok((await new FileAdapter(dir).get('k')).value.who.startsWith('reaper-'));
  assert.deepEqual((await readdir(dir)).filter(n => n.includes('.lock')), []); await rm(dir, { recursive: true, force: true });
});
test('3.5 reaper: if a LIVE generation takes the path between the stale decision and the rename, nothing is removed (in-process hook)', { timeout: 20000 }, async () => {
  const dir = await tmp(); const l = await plantStaleLock(dir, 'k'); let liveToken = 'live-generation-token';
  const a = new FileAdapter(dir, { staleMs: 3000, acquireTimeoutMs: 1500, afterReapCheck: async lock => { // replace the stale lock by a fresh live one
    await rename(lock, lock + '.moved-away'); await mkdir(lock); await writeFile(join(lock, 'owner.json'), JSON.stringify({ token: liveToken, pid: process.pid, host: 'some-other-host', at: Date.now() })); a.afterReapCheck = null; } });
  const p = a.putIfAbsent('k', { who: 'A' }).then(r => r, e => e); await sleep(600);
  assert.equal(JSON.parse(await readFile(join(l, 'owner.json'), 'utf8')).token, liveToken, 'the live lock must still be in place after the reaper resumed');
  const r = await p; assert.equal(r.code, 'lock_timeout', 'A keeps waiting (bounded) instead of stealing a live lock; it is only reaped after ITS heartbeat stays silent');
  await rm(dir, { recursive: true, force: true });
});
test('3.5 reaper: a leftover legacy ".reap" directory (even fresh) never blocks takeover of an abandoned lock', { timeout: 20000 }, async () => {
  const dir = await tmp(); const l = await plantStaleLock(dir, 'k'); await mkdir(l + '.reap');
  const a = new FileAdapter(dir, { staleMs: 3000, acquireTimeoutMs: 8000 }); const r = await a.putIfAbsent('k', { who: 'A' });
  assert.equal(r.ok, true); await rm(dir, { recursive: true, force: true });
});
test('3.5 release: a holder whose lock was replaced never removes the replacement lock, and its late commit is refused', { timeout: 20000 }, async () => {
  const dir = await tmp(); const a = new FileAdapter(dir, { heartbeatMs: 60000, staleMs: 3000 }); let replacement;
  a.beforeCommit = async () => { const l = lockPath(dir, 'k'); await rm(l, { recursive: true, force: true }); await mkdir(l); replacement = join(l, 'owner.json'); await writeFile(replacement, JSON.stringify({ token: 'someone-else', pid: process.pid, host: 'h', at: Date.now() })); };
  const r = await a.putIfAbsent('k', { who: 'A' }).then(x => x, e => e);
  assert.equal(r.code, 'lock_lost'); assert.equal(JSON.parse(await readFile(replacement, 'utf8')).token, 'someone-else', 'release must verify the owner token and leave the replacement in place');
  assert.equal(await new FileAdapter(dir).get('k'), null, 'no write after losing ownership'); await rm(dir, { recursive: true, force: true });
});
