// Child process used by file-adapter tests. argv: dir mode n
import { FileAdapter, TaskStore } from '../api/_lib/task-store.js';
const [dir, mode, n, tag] = process.argv.slice(2);
const a = new FileAdapter(dir, { heartbeatMs: 100, staleMs: 3000 });
const store = new TaskStore(a);
const out = {};
if (mode === 'cas') { // each child increments a shared counter n times with CAS retry
  let done = 0; await a.putIfAbsent('counter', { n: 0 });
  while (done < Number(n)) { const r = await a.get('counter'); const w = await a.compareAndSet('counter', r.version, { n: r.value.n + 1 }); if (w.ok) done++; }
  out.done = done;
} else if (mode === 'nonce') {
  out.consumed = (await store.consumeNonce('a'.repeat(32), { taskId: 't' })).consumed;
} else if (mode === 'claim') {
  out.claimed = (await store.claim('s1', 'same-key-1', tag)).claimed;
} else if (mode === 'hold') { // take the lock, announce, then hang (simulates a process that will be killed)
  a.beforeCommit = async () => { console.log('HOLDING'); await new Promise(() => {}); };
  await a.putIfAbsent('crash-key', { v: 1 });
}
if (mode === 'cs') { // critical-section probe: log enter/exit to a shared file; overlap would interleave entries
  const { appendFileSync } = await import('node:fs');
  a.beforeCommit = async () => { appendFileSync(tag, `in ${process.pid}\n`); await new Promise(r => setTimeout(r, 150)); appendFileSync(tag, `out ${process.pid}\n`); };
  let ok = 0; for (let i = 0; i < Number(n); i++) { try { if ((await a.putIfAbsent(`cs-${i}`, { pid: process.pid })).ok) ok++; } catch (e) { out.err = e.code; } }
  out.ok = ok;
}
if (mode === 'reap-pause') { // Phase 3.5: a reaper that decides a lock is stale and is then PAUSED until the sentinel file (tag) appears
  const { existsSync } = await import('node:fs');
  const r = new FileAdapter(dir, { heartbeatMs: 100, staleMs: 3000, afterReapCheck: async () => { console.log('PAUSED'); while (!existsSync(tag)) await new Promise(x => setTimeout(x, 20)); } });
  const w = await r.putIfAbsent('k', { who: `reaper-${process.pid}` }); out.ok = w.ok;
}
console.log(JSON.stringify(out));
