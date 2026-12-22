// Phase 3.3 — FileAdapter lock safety. These tests exercise REAL files, REAL processes and REAL elapsed time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile, mkdir, utimes, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { FileAdapter, TaskStore } from '../api/_lib/task-store.js';

const CHILD = new URL('../test-support/fa-child.mjs', import.meta.url).pathname;
const tmp = () => mkdtemp(join(tmpdir(), 'arai-fa-'));
const run = (dir, mode, n = 0, tag = '') => new Promise((res, rej) => {
  const p = spawn(process.execPath, [CHILD, dir, mode, String(n), tag]); let o = ''; let e = '';
  p.stdout.on('data', d => (o += d)); p.stderr.on('data', d => (e += d));
  p.on('close', c => (c === 0 ? res(JSON.parse(o.trim().split('\n').pop())) : rej(new Error(`child ${mode} exit ${c}: ${e}`))));
});
const lockPath = (dir, key) => join(dir, createHash('sha256').update(key).digest('hex') + '.json.lock');
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('a slow holder (>5 s) keeps its lock: a second FileAdapter instance cannot enter early', { timeout: 40000 }, async () => {
  const dir = await tmp(); const events = [];
  const a = new FileAdapter(dir); const b = new FileAdapter(dir); // default timings: 1 s heartbeat, 15 s stale
  a.beforeCommit = async () => { events.push('A:in'); await sleep(6500); events.push('A:commit'); };
  const t0 = Date.now();
  const pa = a.putIfAbsent('k', { who: 'A' }).then(r => { events.push('A:done'); return r; });
  await sleep(300);
  const pb = b.putIfAbsent('k', { who: 'B' }).then(r => { events.push('B:done'); return { ...r, at: Date.now() - t0 }; });
  const [ra, rb] = await Promise.all([pa, pb]);
  assert.equal(ra.ok, true); assert.equal(rb.ok, false);                 // exactly one winner
  assert.ok(rb.at >= 6400, `B entered the critical section after ${rb.at} ms, before A finished`);
  assert.deepEqual(events, ['A:in', 'A:commit', 'A:done', 'B:done']);
  assert.equal((await a.get('k')).value.who, 'A');
  await rm(dir, { recursive: true, force: true });
});

test('REGRESSION (3.2 bug): a lock held >5 s by a LIVE process is never removed by a waiter', { timeout: 20000 }, async () => {
  const dir = await tmp(); const a = new FileAdapter(dir, { heartbeatMs: 100, staleMs: 2000, acquireTimeoutMs: 6000 });
  let inside = 0, maxInside = 0;
  const op = async () => { inside++; maxInside = Math.max(maxInside, inside); await sleep(5600); inside--; };
  a.beforeCommit = op;
  const p1 = a.putIfAbsent('x', { n: 1 });
  await sleep(200);
  const b = new FileAdapter(dir, { heartbeatMs: 100, staleMs: 2000, acquireTimeoutMs: 6000 });
  b.beforeCommit = op;
  const p2 = b.compareAndSet('x', 1, { n: 2 }).then(r => r, e => e);
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true); assert.equal(maxInside, 1, 'two writers were inside the critical section at once');
  assert.ok(r2.ok === true || r2.code === 'lock_timeout');              // either it waited its turn or it timed out — never overlapped
  await rm(dir, { recursive: true, force: true });
});

test('waiting is bounded: lock_timeout is raised instead of waiting forever or stealing', { timeout: 10000 }, async () => {
  const dir = await tmp(); const a = new FileAdapter(dir, { heartbeatMs: 50, staleMs: 5000 });
  a.beforeCommit = () => sleep(1500);
  const p = a.putIfAbsent('k', { v: 1 }); await sleep(100);
  const b = new FileAdapter(dir, { acquireTimeoutMs: 300, staleMs: 5000 });
  await assert.rejects(b.putIfAbsent('k', { v: 2 }), e => e.code === 'lock_timeout');
  assert.equal((await p).ok, true); assert.equal((await b.get('k')).value.v, 1);
  await rm(dir, { recursive: true, force: true });
});

test('abandoned lock (owner process killed) is recovered and the data is intact', { timeout: 20000 }, async () => {
  const dir = await tmp();
  const child = spawn(process.execPath, [CHILD, dir, 'hold']);
  await new Promise(res => child.stdout.on('data', d => String(d).includes('HOLDING') && res()));
  child.kill('SIGKILL'); await new Promise(r => child.on('close', r));
  assert.ok((await readdir(dir)).some(n => n.endsWith('.lock')), 'precondition: abandoned lock exists');
  const a = new FileAdapter(dir, { heartbeatMs: 100, staleMs: 2000, acquireTimeoutMs: 10000 });
  const r = await a.putIfAbsent('crash-key', { v: 2 });
  assert.equal(r.ok, true);                                             // the killed writer never committed
  assert.equal((await a.get('crash-key')).value.v, 2);
  assert.ok(!(await readdir(dir)).some(n => n.includes('.lock')), 'no lock leftovers');
  await rm(dir, { recursive: true, force: true });
});

test('stale lock from an unknown host is only taken over after the heartbeat has been silent for staleMs', { timeout: 15000 }, async () => {
  const dir = await tmp(); const a = new FileAdapter(dir, { heartbeatMs: 100, staleMs: 1500, acquireTimeoutMs: 400 });
  const l = lockPath(dir, 'k'); await mkdir(l, { recursive: true });
  await writeFile(join(l, 'owner.json'), JSON.stringify({ token: 'x', pid: 1, host: 'some-other-host' }));
  await assert.rejects(a.putIfAbsent('k', { v: 1 }), e => e.code === 'lock_timeout'); // fresh heartbeat: not stale
  const old = new Date(Date.now() - 5000); await utimes(l, old, old);
  assert.equal((await new FileAdapter(dir, { staleMs: 1500 }).putIfAbsent('k', { v: 1 })).ok, true);
  await rm(dir, { recursive: true, force: true });
});

test('fencing: a holder that lost its lock cannot commit', async () => {
  const dir = await tmp(); const a = new FileAdapter(dir, { heartbeatMs: 20 });
  a.beforeCommit = async key => { await rm(lockPath(dir, key), { recursive: true, force: true }); }; // simulate takeover of our lock
  await assert.rejects(a.putIfAbsent('k', { v: 1 }), e => e.code === 'lock_lost');
  assert.equal(await a.get('k'), null);
  assert.deepEqual((await readdir(dir)).filter(n => n.endsWith('.tmp')), [], 'temp file cleaned up');
  await rm(dir, { recursive: true, force: true });
});

test('write interruption leaves the old value intact and no temp or lock files', async () => {
  const dir = await tmp(); const a = new FileAdapter(dir);
  assert.equal((await a.putIfAbsent('k', { v: 1 })).ok, true);
  a.beforeCommit = async () => { throw new Error('disk exploded'); };
  await assert.rejects(a.compareAndSet('k', 1, { v: 2 }), /disk exploded/);
  a.beforeCommit = null;
  const g = await a.get('k'); assert.deepEqual([g.value.v, g.version], [1, 1]);
  assert.deepEqual((await readdir(dir)).filter(n => !n.endsWith('.json')), []);
  assert.equal((await a.compareAndSet('k', 1, { v: 3 })).ok, true);      // lock was released, store still usable
  await rm(dir, { recursive: true, force: true });
});

test('sweep() removes old orphan temp files and abandoned locks only', async () => {
  const dir = await tmp(); const a = new FileAdapter(dir, { tmpMaxAgeMs: 1000, staleMs: 1000 });
  await a.putIfAbsent('k', { v: 1 });
  const orphan = join(dir, 'abc.json.dead.tmp'); await writeFile(orphan, '{'); const old = new Date(Date.now() - 10000); await utimes(orphan, old, old);
  const fresh = join(dir, 'abc.json.fresh.tmp'); await writeFile(fresh, '{');
  const r = await a.sweep(); assert.equal(r.removed, 1);
  const names = await readdir(dir); assert.ok(names.includes('abc.json.fresh.tmp')); assert.ok(!names.includes('abc.json.dead.tmp'));
  assert.equal((await a.get('k')).value.v, 1);
  await rm(dir, { recursive: true, force: true });
});

test('multiple instances in one process: concurrent putIfAbsent has exactly one winner', async () => {
  const dir = await tmp(); const ads = Array.from({ length: 5 }, () => new FileAdapter(dir));
  const rs = await Promise.all(ads.map((x, i) => x.putIfAbsent('same', { i })));
  assert.equal(rs.filter(r => r.ok).length, 1);
  await rm(dir, { recursive: true, force: true });
});

test('concurrent compare-and-set (4 processes x 15 increments) loses no update', { timeout: 60000 }, async () => {
  const dir = await tmp();
  const rs = await Promise.all([1, 2, 3, 4].map(() => run(dir, 'cas', 15)));
  assert.deepEqual(rs.map(r => r.done), [15, 15, 15, 15]);
  const a = new FileAdapter(dir); const g = await a.get('counter');
  assert.equal(g.value.n, 60); assert.equal(g.version, 61);
  await rm(dir, { recursive: true, force: true });
});

test('concurrent approval-nonce consumption across processes has exactly one winner', { timeout: 30000 }, async () => {
  const dir = await tmp();
  const rs = await Promise.all([1, 2, 3, 4, 5].map(() => run(dir, 'nonce')));
  assert.equal(rs.filter(r => r.consumed).length, 1);
  await rm(dir, { recursive: true, force: true });
});

test('concurrent idempotency claim across processes has exactly one claimant', { timeout: 30000 }, async () => {
  const dir = await tmp();
  const rs = await Promise.all([1, 2, 3, 4, 5].map(i => run(dir, 'claim', 0, `task-${i}`)));
  assert.equal(rs.filter(r => r.claimed).length, 1);
  await rm(dir, { recursive: true, force: true });
});

test('TaskStore.info reports honest capabilities for each adapter', async () => {
  const { MemoryAdapter } = await import('../api/_lib/task-store.js');
  const m = new TaskStore(new MemoryAdapter()).info; const f = new TaskStore(new FileAdapter('/tmp/x')).info;
  assert.deepEqual([m.durable, m.scope, m.globalIdempotency, m.globalApprovalConsumption, m.sessionRevocation], [false, 'process', false, false, 'process-local']);
  assert.deepEqual([f.durable, f.scope, f.globalIdempotency, f.globalApprovalConsumption, f.sessionRevocation], [true, 'same-host', false, false, 'same-host']);
});

// ---------------- Phase 3.4 additions ----------------
import { appendFileSync, readFileSync } from 'node:fs';
const spawnRaw = (dir, mode, n, tag) => new Promise((res, rej) => { const p = spawn(process.execPath, [CHILD, dir, mode, String(n), tag]); let o = '', e = ''; p.stdout.on('data', d => (o += d)); p.stderr.on('data', d => (e += d)); p.on('close', c => (c === 0 ? res(JSON.parse(o.trim().split('\n').pop())) : rej(new Error(`child exit ${c}: ${e}`)))); });
const assertNoOverlap = file => { const lines = readFileSync(file, 'utf8').trim().split('\n'); let open = null; for (const l of lines) { const [k, pid] = l.split(' '); if (k === 'in') { assert.equal(open, null, `overlap: ${pid} entered while ${open} inside`); open = pid; } else { assert.equal(open, pid); open = null; } } return lines.length / 2; };

test('3.4: simultaneous stale-lock takeover by 5 processes — exactly one enters at a time, no lost writes', { timeout: 60000 }, async () => {
  const dir = await tmp(); await mkdir(dir, { recursive: true });
  for (let i = 0; i < 3; i++) { const l = lockPath(dir, `cs-${i}`); await mkdir(l); await writeFile(join(l, 'owner.json'), JSON.stringify({ token: 'dead', pid: 2147483000, host: (await import('node:os')).hostname() })); const old = new Date(Date.now() - 60000); await utimes(l, old, old); } // abandoned locks, dead pid
  const log = join(dir, 'cs.log'); const rs = await Promise.all([1, 2, 3, 4, 5].map(() => spawnRaw(dir, 'cs', 3, log)));
  assert.ok(rs.every(r => !r.err), JSON.stringify(rs));
  assert.equal(rs.reduce((n, r) => n + r.ok, 0), 3, 'each of the 3 keys has exactly one winner');
  assert.equal(assertNoOverlap(log), 3, 'only the 3 winning writes reach commit, each alone in the critical section');
  await rm(dir, { recursive: true, force: true });
});
test('3.4: a lock whose heartbeat is merely DELAYED (< staleMs) is not stolen', { timeout: 20000 }, async () => {
  const dir = await tmp(); const a = new FileAdapter(dir, { heartbeatMs: 1500, staleMs: 4000 }); // beats slower than the waiter polls, still well inside staleMs
  a.beforeCommit = () => sleep(3500);
  const p = a.putIfAbsent('k', { who: 'A' }); await sleep(100);
  const b = new FileAdapter(dir, { staleMs: 4000, acquireTimeoutMs: 15000 }); const rb = await b.putIfAbsent('k', { who: 'B' });
  assert.equal((await p).ok, true); assert.equal(rb.ok, false); assert.equal((await b.get('k')).value.who, 'A');
  await rm(dir, { recursive: true, force: true });
});
test('3.4: a holder that stops heartbeating (frozen) is replaced, and its late commit is refused (fencing)', { timeout: 20000 }, async () => {
  const dir = await tmp(); const a = new FileAdapter(dir, { heartbeatMs: 60000, staleMs: 800, hardStaleMs: 1200 }); // heartbeat effectively never fires = frozen holder
  a.beforeCommit = () => sleep(3000);
  const pa = a.putIfAbsent('k', { who: 'A' }).then(r => r, e => e); await sleep(100);
  const b = new FileAdapter(dir, { staleMs: 800, hardStaleMs: 1200, acquireTimeoutMs: 10000 }); const rb = await b.putIfAbsent('k', { who: 'B' });
  const ra = await pa;
  assert.equal(rb.ok, true); assert.equal(ra.code, 'lock_lost', 'the frozen holder must not commit'); assert.equal((await b.get('k')).value.who, 'B');
  assert.deepEqual((await readdir(dir)).filter(n => n.endsWith('.tmp') || n.includes('.lock')), []);
  await rm(dir, { recursive: true, force: true });
});
test('3.4: concurrent writers with real contention never overlap in the critical section (6 processes)', { timeout: 60000 }, async () => {
  const dir = await tmp(); const log = join(dir, 'cs.log');
  const rs = await Promise.all([1, 2, 3, 4, 5, 6].map(() => spawnRaw(dir, 'cs', 2, log)));
  assert.ok(rs.every(r => !r.err)); assert.equal(rs.reduce((n, r) => n + r.ok, 0), 2); assertNoOverlap(log);
  await rm(dir, { recursive: true, force: true });
});
