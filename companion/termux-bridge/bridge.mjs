#!/usr/bin/env node
// ALLROUNDER AI — Scoped Termux Local Bridge Runner (outbound polling, zero arbitrary shell).
// Usage:
//   ALLROUNDER_URL="https://your-app.vercel.app" //   TERMUX_BRIDGE_TOKEN="your-secret-token" //   DEVICE_ID="android-tab-1" //   node companion/termux-bridge/bridge.mjs
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checkMikaHealth, exportMikaTaskLog, submitMikaTask } from './mika-task.mjs';

const runFile = promisify(execFile);
const BASE = (process.env.ALLROUNDER_URL || '').replace(/\/+$/, '');
const TOKEN = process.env.TERMUX_BRIDGE_TOKEN || '';
const DEVICE_ID = process.env.DEVICE_ID || 'termux-tablet-1';
const POLL_MS = Math.max(Number(process.env.POLL_MS || 4000), 2000);

if (!BASE || !TOKEN) {
  console.error('Set ALLROUNDER_URL and TERMUX_BRIDGE_TOKEN in your Termux shell before starting.');
  process.exit(2);
}

async function api(body) {
  const res = await fetch(`${BASE}/api/missions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-bridge-token': TOKEN },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function executeScoped(job) {
  const { action, args } = job;
  if (action === 'termux.open_url') {
    await runFile('termux-open-url', [args.url], { timeout: 10_000 });
    return { ok: true, summary: `Opened ${args.url}`, exitCode: 0, output: '' };
  }
  if (action === 'termux.notify') {
    await runFile('termux-notification', ['--title', args.title, '--content', args.content], { timeout: 10_000 });
    return { ok: true, summary: 'Notification shown', exitCode: 0, output: '' };
  }
  if (action === 'termux.toast') {
    await runFile('termux-toast', [args.text], { timeout: 10_000 });
    return { ok: true, summary: 'Toast shown', exitCode: 0, output: '' };
  }
  if (action === 'termux.clipboard_set') {
    await runFile('termux-clipboard-set', [args.text], { timeout: 10_000 });
    return { ok: true, summary: 'Clipboard updated', exitCode: 0, output: '' };
  }
  if (action === 'termux.playwright_read') {
    const script = new URL('./playwright-fetch.mjs', import.meta.url).pathname;
    const { stdout } = await runFile(process.execPath, [script, args.url], { timeout: 20_000, maxBuffer: 128 * 1024 });
    const result = JSON.parse(stdout);
    if (!result.ok) throw new Error(result.error || 'Public website research failed.');
    return {
      ok: true,
      summary: `Read public page with ${result.engine} (${result.status})`,
      exitCode: 0,
      output: JSON.stringify(result).slice(0, 20_000)
    };
  }
  if (action === 'termux.mika_task') {
    const task = await submitMikaTask(args.goal, {
      runFile, waitForResult: args.wait, timeoutSec: args.timeoutSec
    });
    return {
      ok: true,
      summary: `Submitted to Mika (${task.taskId}, ${task.status})`,
      exitCode: 0,
      output: JSON.stringify({ task_id: task.taskId, status: task.status, output: task.output })
    };
  }
  if (action === 'termux.mika_doctor') {
    const status = await checkMikaHealth({ runFile });
    return {
      ok: status.ok,
      summary: status.summary,
      exitCode: status.ok ? 0 : 1,
      output: ''
    };
  }
  if (action === 'termux.mika_export') {
    const log = await exportMikaTaskLog(args.taskId, { runFile });
    return {
      ok: true,
      summary: `Exported redacted Mika log for ${log.task_id} (${log.events.length} events${log.partial ? ', partial' : ''})`,
      exitCode: 0,
      output: JSON.stringify(log)
    };
  }
  if (action === 'termux.run_approved_test') {
    if (args.preset === 'freellmapi_health') {
      const r = await fetch(process.env.FREELLMAPI_LOCAL_URL || 'http://127.0.0.1:3001/v1/models');
      return { ok: r.ok, summary: `FreeLLMAPI local status ${r.status}`, exitCode: r.ok ? 0 : 1, output: (await r.text()).slice(0, 1500) };
    }
    if (args.preset === 'npm_test') {
      const { stdout, stderr } = await runFile('npm', ['test'], { timeout: 120_000 });
      return { ok: true, summary: 'npm test completed', exitCode: 0, output: (stdout || stderr).slice(-2000) };
    }
    if (args.preset === 'live_turso') {
      const { stdout, stderr } = await runFile('npm', ['run', 'live:turso'], { timeout: 60_000 });
      return { ok: true, summary: 'live:turso completed', exitCode: 0, output: (stdout || stderr).slice(-2000) };
    }
  }
  return { ok: false, summary: `Unsupported action: ${action}`, exitCode: 1, output: '' };
}

console.log(`[ALLROUNDER Termux Bridge] Polling ${BASE} as ${DEVICE_ID} every ${POLL_MS}ms...`);
for (;;) {
  try {
    const { claimed } = await api({ op: 'claim', deviceId: DEVICE_ID, actions: [
      'termux.open_url', 'termux.notify', 'termux.toast', 'termux.clipboard_set',
      'termux.mika_task', 'termux.mika_doctor', 'termux.mika_export', 'termux.playwright_read', 'termux.run_approved_test'
    ] });
    if (claimed?.job) {
      const { job, nonce } = claimed;
      console.log(`[job ${job.id}] Running ${job.action}...`);
      let result;
      try { result = await executeScoped(job); }
      catch (e) { result = { ok: false, summary: e.message.slice(0, 200), exitCode: 1, output: '' }; }
      await api({ op: 'complete', jobId: job.id, deviceId: DEVICE_ID, nonce, ...result });
      console.log(`[job ${job.id}] Done (ok=${result.ok}).`);
    }
  } catch (e) {
    console.error('[bridge poll error]', e.message);
  }
  await new Promise(r => setTimeout(r, POLL_MS));
}
