// Regression for the FileAdapter reaper race (two reapers both passing the stale check, then displacing a live replacement lock).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, rm } from 'node:fs/promises';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { FileAdapter } from '../api/_lib/task-store.js';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lockFor = (dir, key) => join(dir, createHash('sha256').update(key).digest('hex') + '.json.lock');
async function staleLock(dir, key) { const l = lockFor(dir, key); await mkdir(l, { recursive: true }); await writeFile(join(l, 'owner.json'), JSON.stringify({ token: 'dead', pid: 2147483000, host: hostname() })); const old = new Date(Date.now() - 60000); await utimes(l, old, old); }
test('two reapers are never inside the stale-decision window at the same time (guarded reaping)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fl-')); await staleLock(dir, 'k');
  let inside = 0, maxInside = 0;
  const hook = async () => { inside++; maxInside = Math.max(maxInside, inside); await sleep(150); inside--; };
  const a = new FileAdapter(dir, { afterReapCheck: hook, acquireTimeoutMs: 8000 }), b = new FileAdapter(dir, { afterReapCheck: hook, acquireTimeoutMs: 8000 });
  const r = await Promise.all([a.putIfAbsent('k', { who: 'a' }), b.putIfAbsent('k', { who: 'b' })]);
  assert.equal(r.filter(x => x.ok).length, 1, 'exactly one writer wins'); assert.equal(maxInside, 1, 'reapers must be serialised'); await rm(dir, { recursive: true, force: true });
});
test('a fresh lock displaced before owner.json is written is retried, not surfaced as ENOENT or deleted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fl-')); const a = new FileAdapter(dir, { acquireTimeoutMs: 5000 });
  const r = await Promise.all(Array.from({ length: 8 }, (_, i) => a.putIfAbsent('k2', { i }))); assert.equal(r.filter(x => x.ok).length, 1); await rm(dir, { recursive: true, force: true });
});

// ---- Phase 3.9F guard hardening ----
const guardPath = (dir, key) => lockFor(dir, key) + '.reap';
async function mkGuard(dir, key, owner, ageMs) { const g = guardPath(dir, key); await mkdir(g, { recursive: true }); if (owner) await writeFile(join(g, 'owner.json'), JSON.stringify(owner)); const t = new Date(Date.now() - ageMs); await utimes(g, t, t); return g; }
test('guard owned by a LIVE process is not removed just because it is old (within the hard limit)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fl-')); await staleLock(dir, 'g1'); await mkGuard(dir, 'g1', { token: 'live', pid: process.pid, host: hostname() }, 5000);
  const a = new FileAdapter(dir, { staleMs: 2000, acquireTimeoutMs: 1200 });
  await assert.rejects(a.putIfAbsent('g1', { v: 1 }), e => e.code === 'lock_timeout'); // blocked by the live guard; the stale lock was NOT displaced
  const { stat } = await import('node:fs/promises'); await stat(lockFor(dir, 'g1')); await rm(dir, { recursive: true, force: true });
});
test('guard owned by a DEAD pid is recovered and the stale lock is taken over', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fl-')); await staleLock(dir, 'g2'); await mkGuard(dir, 'g2', { token: 'dead', pid: 2147483000, host: hostname() }, 3000);
  const a = new FileAdapter(dir, { staleMs: 2000, acquireTimeoutMs: 6000 }); assert.equal((await a.putIfAbsent('g2', { v: 1 })).ok, true); await rm(dir, { recursive: true, force: true });
});
test('a reaper whose guard was taken over while paused ABORTS and does not rename the lock (fencing)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fl-')); await staleLock(dir, 'g3'); const lock = lockFor(dir, 'g3'); let renamedAway = false;
  const a = new FileAdapter(dir, { staleMs: 2000, acquireTimeoutMs: 400, afterReapCheck: async () => { await writeFile(join(guardPath(dir, 'g3'), 'owner.json'), JSON.stringify({ token: 'usurper', pid: process.pid, host: hostname() })); } });
  await assert.rejects(a.putIfAbsent('g3', { v: 1 }), e => e.code === 'lock_timeout');
  const { stat } = await import('node:fs/promises'); await stat(join(lock, 'owner.json')); // the stale lock directory is still in place: the paused reaper did not displace anything
  await rm(dir, { recursive: true, force: true });
});
