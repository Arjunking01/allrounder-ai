import React, { useCallback, useEffect, useState } from 'react';
import { bridgeApi } from './lib/run-client.js';

const PRESETS = [
  { id: 'freellmapi_health', label: 'Check local FreeLLMAPI health (127.0.0.1:3001)' },
  { id: 'npm_test', label: 'Run npm test locally in Termux' },
  { id: 'live_turso', label: 'Run npm run live:turso locally' }
];

function getMikaTaskId(job) {
  try { return JSON.parse(job.result?.output || '').task_id || ''; } catch { return ''; }
}

function getBackgroundTaskLog(job) {
  try { return JSON.stringify(JSON.parse(job.result?.output || ''), null, 2); } catch { return ''; }
}

export default function DeviceBridgePanel({ api }) {
  const br = React.useMemo(() => bridgeApi(api), [api]);
  const [jobs, setJobs] = useState([]);
  const [action, setAction] = useState('termux.open_url');
  const [url, setUrl] = useState('https://');
  const [title, setTitle] = useState('ALLROUNDER AI');
  const [content, setContent] = useState('');
  const [clipText, setClipText] = useState('');
  const [fileHandoffPrompt, setFileHandoffPrompt] = useState('');
  const [mikaGoal, setMikaGoal] = useState('');
  const [androidGoal, setAndroidGoal] = useState('');
  const [androidPackage, setAndroidPackage] = useState('');
  const [waitForMikaResult, setWaitForMikaResult] = useState(false);
  const [mikaTimeoutSec, setMikaTimeoutSec] = useState(45);
  const [preset, setPreset] = useState('freellmapi_health');
  const [confirmL3, setConfirmL3] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [handoffProvider, setHandoffProvider] = useState('grok');
  const [handoffPrompt, setHandoffPrompt] = useState('');
  const [diag, setDiag] = useState(null);

  const load = useCallback(async () => {
    try { const d = await br.list(); setJobs(d.jobs || []); } catch (e) { setMsg(e.message || 'Could not load Termux bridge jobs.'); }
  }, [br]);

  useEffect(() => { load(); }, [load]);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setMsg('');
    try {
      const args = action === 'termux.open_url' ? { url }
        : action === 'termux.playwright_read' ? { url }
        : action === 'termux.handoff_file_prompt' ? { prompt: fileHandoffPrompt }
        : action === 'termux.notify' ? { title, content }
        : (action === 'termux.clipboard_set' || action === 'termux.toast') ? { text: clipText }
        : action === 'termux.mika_task' ? { goal: mikaGoal, wait: waitForMikaResult, timeoutSec: mikaTimeoutSec }
        : action === 'android.bg_task' ? { goal: androidGoal, packageName: androidPackage }
        : { preset };
      const needsLevel3 = ['termux.run_approved_test', 'termux.mika_task', 'android.bg_task'].includes(action);
      const d = await br.enqueue(action, args, needsLevel3 ? confirmL3 : false);
      setMsg(`Queued ${d.job.action} (${d.job.id}). Waiting for a device bridge runner.`);
      setConfirmL3(false);
      await load();
    } catch (err) {
      setMsg(`Error: ${err.message}${err.code ? ` (${err.code})` : ''}`);
    } finally { setBusy(false); }
  }

  async function sendAiHandoff(e) {
    e.preventDefault();
    setBusy(true); setMsg('');
    try {
      const d = await api.act({ action: 'bridge_ai_handoff', provider: handoffProvider, prompt: handoffPrompt });
      setMsg(d.note || 'AI handoff queued.');
      setHandoffPrompt('');
      await load();
    } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  async function runGatewayCheck() {
    setBusy(true); setMsg('');
    try {
      const d = await api.act({ action: 'config_diagnose', live: true });
      setDiag(d.config || null);
      setMsg(d.config?.issues?.length ? `Gateway check found ${d.config.issues.length} issue(s).` : 'Gateway configuration looks healthy.');
    } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  async function checkMikaStatus() {
    setBusy(true); setMsg('');
    try {
      const d = await br.enqueue('termux.mika_doctor', {});
      setMsg(`Queued Mika status check (${d.job.id}). Waiting for a Termux bridge runner.`);
      await load();
    } catch (err) { setMsg(`Error: ${err.message}${err.code ? ` (${err.code})` : ''}`); } finally { setBusy(false); }
  }

  async function exportMikaLog(taskId) {
    setBusy(true); setMsg('');
    try {
      const d = await br.enqueue('termux.mika_export', { taskId });
      setMsg(`Queued redacted Mika log export (${d.job.id}).`);
      await load();
    } catch (err) { setMsg(`Error: ${err.message}${err.code ? ` (${err.code})` : ''}`); } finally { setBusy(false); }
  }

  async function cancelJob(jobId) {
    setBusy(true); setMsg('');
    try { await br.cancel(jobId); await load(); } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  return (
    <details className="storage-panel">
      <summary>Android Device Bridge ({jobs.length} job{jobs.length === 1 ? '' : 's'})</summary>
      <p className="muted">Queue narrowly allowlisted actions for the Android companion or Termux runner. Arbitrary shell commands are blocked.</p>
      <form className="ws-form" onSubmit={submit}>
        <label>Device action
          <select value={action} onChange={e => { setAction(e.target.value); setConfirmL3(false); }}>
            <option value="termux.open_url">Open URL</option>
            <option value="termux.playwright_read">Read public URL (local Playwright/fetch)</option>
            <option value="termux.handoff_file_prompt">Send prompt + Downloads file to an AI app</option>
            <option value="termux.toast">Toast</option>
            <option value="termux.notify">Notification</option>
            <option value="termux.clipboard_set">Clipboard</option>
            <option value="termux.mika_task">Start a Mika task on this phone (Level 3)</option>
            <option value="termux.run_approved_test">Run approved diagnostic preset (Level 3)</option>
            <option value="android.bg_task">Background App Task (Level 3)</option>
          </select>
        </label>
        {action === 'termux.open_url' && <label>URL (http/https only) <input type="url" required value={url} onChange={e => setUrl(e.target.value)} placeholder="https://example.com"/></label>}
        {action === 'termux.playwright_read' && <label>Public URL (private hosts and credentials are blocked) <input type="url" required maxLength={2048} value={url} onChange={e => setUrl(e.target.value)} placeholder="https://example.com"/></label>}
        {action === 'termux.handoff_file_prompt' && <>
          <label>Prompt to prefill on the tablet (max 6000 characters) <textarea rows={3} required maxLength={6000} value={fileHandoffPrompt} onChange={e => setFileHandoffPrompt(e.target.value)} placeholder="Prepare this selected file for review…"/></label>
          <p className="muted">Opens the native read-only Downloads picker. You choose the file and tap Send; this action does not share or send it by itself.</p>
        </>}
        {action === 'termux.notify' && <><label>Title <input required maxLength={80} value={title} onChange={e => setTitle(e.target.value)}/></label><label>Message <input required maxLength={300} value={content} onChange={e => setContent(e.target.value)} placeholder="Mission update"/></label></>}
        {(action === 'termux.clipboard_set' || action === 'termux.toast') && <label>{action === 'termux.toast' ? 'Toast message (max 200 chars)' : 'Text (no secrets)'} <textarea rows={2} required maxLength={action === 'termux.toast' ? 200 : 2000} value={clipText} onChange={e => setClipText(e.target.value)}/></label>}
        {action === 'termux.mika_task' && <>
          <label>Task for Mika (max 2000 characters) <textarea rows={3} required maxLength={2000} value={mikaGoal} onChange={e => setMikaGoal(e.target.value)} placeholder="Summarize this page and list the main points"/></label>
          <p className="muted">This sends a task to Mika on your phone. Mika uses its own confirmation rules for sensitive actions.</p>
          <label className="run-ack"><input type="checkbox" checked={confirmL3} onChange={e => setConfirmL3(e.target.checked)}/> I explicitly approve starting this Mika task on my phone (Level 3).</label>
          <label className="run-ack"><input type="checkbox" checked={waitForMikaResult} onChange={e => setWaitForMikaResult(e.target.checked)}/> Wait for final result</label>
          {waitForMikaResult && <label>Wait timeout (10–90 seconds)
            <select value={mikaTimeoutSec} onChange={e => setMikaTimeoutSec(Number(e.target.value))}>
              {[10, 30, 45, 50, 60, 75, 90].map(seconds => <option key={seconds} value={seconds}>{seconds} seconds</option>)}
            </select>
          </label>}
        </>}
        {action === 'termux.run_approved_test' && <>
          <label>Diagnostic preset <select value={preset} onChange={e => setPreset(e.target.value)}>{PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
          <label className="run-ack"><input type="checkbox" checked={confirmL3} onChange={e => setConfirmL3(e.target.checked)}/> I explicitly approve running this local diagnostic on my Termux device (Level 3).</label>
        </>}
        {action === 'android.bg_task' && <>
          <label>Target app package <input required maxLength={180} value={androidPackage} onChange={e => setAndroidPackage(e.target.value)} placeholder="com.example.notes" autoCapitalize="none" autoCorrect="off"/></label>
          <label>Task (max 2000 characters) <textarea rows={3} required maxLength={2000} value={androidGoal} onChange={e => setAndroidGoal(e.target.value)} placeholder="Open the app and summarize the visible non-sensitive page"/></label>
          <p className="muted">Runs locally using your configured local model endpoint. Banking, payment, password, and OTP surfaces are blocked; screenshots are not captured.</p>
          <label className="run-ack"><input type="checkbox" checked={confirmL3} onChange={e => setConfirmL3(e.target.checked)}/> I explicitly approve this background app task (Level 3).</label>
        </>}
        <div className="mission-actions">
          <button disabled={busy || (['termux.run_approved_test', 'termux.mika_task', 'android.bg_task'].includes(action) && !confirmL3) || (action === 'termux.mika_task' && !mikaGoal.trim()) || (action === 'android.bg_task' && (!androidGoal.trim() || !androidPackage.trim())) || (action === 'termux.handoff_file_prompt' && !fileHandoffPrompt.trim())}>Queue device action</button>
          <button type="button" disabled={busy} onClick={load}>Refresh</button><button type="button" disabled={busy} onClick={runGatewayCheck}>Check FreeLLMAPI gateway</button>
          <button type="button" disabled={busy} onClick={checkMikaStatus}>Check Mika Status</button>
        </div>
      </form>
      <form className="ws-form" onSubmit={sendAiHandoff}>
        <label>Cross-AI Tablet Handoff (copy prompt + open site for you to tap Send)
          <select value={handoffProvider} onChange={e => setHandoffProvider(e.target.value)}>
            <option value="grok">Grok (grok.com)</option>
            <option value="chatgpt">ChatGPT (chatgpt.com)</option>
            <option value="gemini">Gemini (gemini.google.com)</option>
            <option value="claude">Claude (claude.ai)</option>
          </select>
        </label>
        <label>Prompt / decision request <textarea rows={2} required maxLength={2000} value={handoffPrompt} onChange={e => setHandoffPrompt(e.target.value)} placeholder="Paste the prompt or project question to hand off…"/></label>
        <button disabled={busy || !handoffPrompt.trim()}>Send to tablet AI app</button>
      </form>
      {msg && <p role="status">{msg}</p>}
      {diag && <div className="ws-confirm" role="status">
        <b>Gateway diagnostics</b> (strong models declared: {diag.strongModelsDeclared ?? 0})
        {diag.issues?.length > 0 && <ul>{diag.issues.map((x, i) => <li key={i}>{x}</li>)}</ul>}
        {diag.live?.length > 0 && <ul>{diag.live.map((x, i) => <li key={i}><b>{x.id}</b>: {x.catalogueStatus} ({x.models ?? 0} live models)</li>)}</ul>}
      </div>}
      {jobs.length > 0 && <ul className="run-ledger">{jobs.slice(0, 10).map(j => (
        <li key={j.id}>
          <b>{j.action}</b> · <span>{j.state}</span>{j.deviceId ? ` · ${j.deviceId}` : ''}{j.result?.summary ? ` · ${j.result.summary}` : ''}
          {j.action === 'android.bg_task' && ['completed', 'failed'].includes(j.state) && getBackgroundTaskLog(j) &&
            <details><summary>Background task log</summary><pre>{getBackgroundTaskLog(j)}</pre></details>}
          {j.action === 'termux.mika_task' && ['completed', 'failed'].includes(j.state) && getMikaTaskId(j) &&
            <> <button type="button" disabled={busy} onClick={() => exportMikaLog(getMikaTaskId(j))}>View redacted Mika log</button></>}
          {j.action === 'termux.mika_export' && j.result?.output && <details>
            <summary>View redacted Mika log</summary>
            <pre>{j.result.output}</pre>
          </details>}
          {j.action === 'termux.playwright_read' && j.result?.output && <details>
            <summary>View redacted public research</summary>
            <pre>{j.result.output}</pre>
          </details>}
          {['queued', 'claimed'].includes(j.state) && <> <button type="button" disabled={busy} onClick={() => cancelJob(j.id)}>Cancel</button></>}
        </li>
      ))}</ul>}
    </details>
  );
}
