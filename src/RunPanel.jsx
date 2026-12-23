import React, { useCallback, useEffect, useRef, useState } from 'react';
import { runApi, runButtons, stepUntilSettled, STATE_TEXT, verificationText, usageSummary, subtaskRows, criteriaRows, previewExpected, preflightApply } from './lib/run-client.js';
import { bytesLabel } from './lib/mission-client.js';
import ConfirmDialog from './ConfirmDialog.jsx';
// Orchestration runs for an APPROVED plan. Every number and label comes from the persisted server run; nothing here is simulated. Nothing runs uploaded code.
export default function RunPanel({ api, missionId, wsId, plan, onChanged }) {
  const r = React.useMemo(() => runApi(api, missionId, wsId), [api, missionId, wsId]);
  const [runs, setRuns] = useState([]); const [sel, setSel] = useState(''); const [objective, setObjective] = useState(plan?.summary || ''); const [runMode, setRunMode] = useState('super_agent'); const [busy, setBusy] = useState(''); const [msg, setMsg] = useState(null); const [preview, setPreview] = useState(null); const [ack, setAck] = useState(false); const [deployAck, setDeployAck] = useState(false); const [linkWarning, setLinkWarning] = useState(null); const [confirmCancel, setConfirmCancel] = useState(false); const stopRef = useRef(false);
  const run = runs.find(x => x.id === sel) || null;
  const load = useCallback(async (keep) => { try { const d = await r.list(); setRuns(d.runs || []); if (!keep && d.runs?.length && !sel) setSel(d.runs[0].id); } catch (e) { setMsg({ kind: 'error', text: `${e.message}${e.code ? ` (${e.code})` : ''}` }); } }, [r, sel]);
  useEffect(() => { load(); }, [load]);
  const upsert = nr => setRuns(rs => (rs.some(x => x.id === nr.id) ? rs.map(x => (x.id === nr.id ? nr : x)) : [nr, ...rs]));
  const noteLink = d => { if (d && Object.prototype.hasOwnProperty.call(d, 'linkWarning')) setLinkWarning(d.linkWarning || null); return d; };
  const reconcile = () => guard('Repairing mission link', async () => { const d = await r.reconcile(); if (d.failed?.length) setLinkWarning({ code: 'mission_link_failed', message: `Could not link ${d.failed.length} run(s) (${d.failed.join(', ')}). The runs are saved; try again later.` }); else { setLinkWarning(null); setMsg({ kind: 'ok', text: `Mission link verified for ${d.runs} run(s); ${d.repaired.length} repaired.` }); } onChanged?.(); });
  const guard = async (label, fn) => { setBusy(label); setMsg(null); try { await fn(); } catch (e) { setMsg({ kind: 'error', text: `${e.message}${e.code ? ` (${e.code})` : ''}` }); await load(true); } finally { setBusy(''); } };
  const create = () => guard('Creating run', async () => { const d = noteLink(await r.create(plan.id, objective.trim(), objective.trim().slice(0, 80), undefined, runMode)); upsert(d.run); setSel(d.run.id); setPreview(null); setMsg({ kind: 'ok', text: d.note }); onChanged?.(); });
  const doStep = key => guard({ plan: 'Planning', step: 'Running one step', resume: 'Resuming', pause: 'Pausing', cancel: 'Cancelling', preview: 'Loading preview' }[key] || 'Working', async () => {
    if (key === 'plan') upsert(noteLink(await r.plan(run.id)).run); else if (key === 'step') upsert(noteLink(await r.step(run.id)).run); else if (key === 'resume') upsert(noteLink(await r.resume(run.id)).run); else if (key === 'pause') upsert(noteLink(await r.pause(run.id)).run); else if (key === 'cancel') upsert(noteLink(await r.cancel(run.id)).run);
    else if (key === 'preview') { setPreview((await r.preview(run.id)).preview); setAck(false); } onChanged?.(); });
  const auto = () => guard('Running steps', async () => { stopRef.current = false; await stepUntilSettled(r, run.id, { onUpdate: upsert, shouldStop: () => stopRef.current }); onChanged?.(); });
  const approveDeploy = () => guard('Recording Level-3 deploy approval', async () => { const d = await r.requestDeploy(run.id); setDeployAck(false); setMsg({ kind: 'ok', text: d.note || 'Deploy approved.' }); onChanged?.(); });
  const apply = () => guard('Applying approved changes', async () => { const d = noteLink(await r.apply(run.id, previewExpected(preview))); upsert(d.run); setPreview(null); setAck(false); setMsg({ kind: 'ok', text: `Applied ${d.applied?.edits?.length ?? 0} file(s) in batch ${d.applied?.batchId || '—'}. ${d.run.state === 'completed' ? 'Run completed.' : 'Run state: ' + (STATE_TEXT[d.run.state] || d.run.state)}` }); onChanged?.(); });
  const u = usageSummary(run);
  return (
    <fieldset className="run-panel"><legend>4c · Orchestrated run (CORE plans, workers implement, independent review)</legend>
      <p className="muted">Uses the approved plan “{plan.summary}” — runs can only propose files inside: {plan.scope.join(', ')}. Nothing is written to the working copy until you approve the preview.</p>
      <div aria-live="polite" aria-busy={!!busy}>{busy && <p role="status">{busy}…</p>}{linkWarning && <div role="alert" className="link-warning"><b>Mission link warning:</b> {linkWarning.message} <button disabled={!!busy} onClick={reconcile}>Repair link</button></div>}{msg && <p role={msg.kind === 'error' ? 'alert' : 'status'} className={`ws-msg ws-${msg.kind}`}>{msg.kind === 'error' ? 'Error: ' : ''}{msg.text}</p>}</div>
      <label>Objective for this run <textarea rows={2} maxLength={2000} value={objective} onChange={e => setObjective(e.target.value)}/></label>
      <label>Execution mode <select value={runMode} onChange={e => setRunMode(e.target.value)}><option value="super_agent">Super Agent (domain specialist + 2 economical workers)</option><option value="dual_small_worker">Dual small workers (1 strong planner + 2 small parallel)</option><option value="standard">Standard (1 worker per step)</option></select></label>
      <button disabled={!!busy || objective.trim().length < 10} onClick={create}>Create run</button>
      {runs.length > 0 && <label>Run <select value={sel} onChange={e => { setSel(e.target.value); setPreview(null); }}>{runs.map(x => <option key={x.id} value={x.id}>{x.title} · {STATE_TEXT[x.state] || x.state}</option>)}</select></label>}
      {run && <div className="run-body">
        <p><b>{STATE_TEXT[run.state] || run.state}</b>{run.waiting ? ` — ${run.waiting.reason.replaceAll('_', ' ')}; your progress is saved` : ''}</p>
        <details open={run.mode === 'super_agent'}><summary>Super Agent receipt · domain: {run.domain || 'general'}</summary>
          <p><b>Strong specialist model(s):</b> {run.modelPairing?.strong?.join(', ') || run.plan?.plannedBy?.model || 'Not used yet'}</p>
          <p><b>Economical worker model(s):</b> {run.modelPairing?.economical?.join(', ') || 'Not used yet'}</p>
          <p><b>Skills loaded:</b> {[...new Set(Object.values(run.skills || {}).flatMap(meta => (meta?.loaded || []).map(skill => skill.id)))].join(', ') || 'None yet'}</p>
          <p><b>Project memory hits:</b> {(run.memoryHits || []).map(hit => hit.topic).join(', ') || 'None yet'}</p>
          {run.research && <p><b>Bounded web research:</b> {run.research.status}{run.research.url ? ` · ${run.research.url} · ${run.research.chars} chars` : run.research.reason ? ` · ${run.research.reason}` : ''}</p>}
        </details>
        {run.error && <div role="alert"><b>{run.error.code.replaceAll('_', ' ')}</b>: {run.error.message}</div>}
        <div className="mission-actions">{runButtons(run).map(b => <button key={b.key} disabled={!!busy} onClick={() => (b.key === 'auto' ? auto() : b.key === 'cancel' ? setConfirmCancel(true) : doStep(b.key))}>{b.label}</button>)}{busy === 'Running steps' && <button onClick={() => { stopRef.current = true; }}>Stop after this step</button>}<button disabled={!!busy} onClick={() => load(true)}>Refresh</button></div>
        {run.plan && <details open><summary>Plan · {run.subtasks.length} subtasks (planned by {run.plan.plannedBy?.provider} · {run.plan.plannedBy?.model})</summary><p>{run.plan.summary}</p>{run.plan.architecture && <p className="muted">{run.plan.architecture}</p>}
          <div className="run-scroll"><table className="run-table"><caption className="sr-only">Subtasks</caption><thead><tr><th>ID</th><th>Task</th><th>Tier</th><th>Depends on</th><th>State</th><th>Model (last attempt)</th><th>Attempts</th><th>Deterministic checks</th><th>Review</th></tr></thead><tbody>
            {subtaskRows(run).map(s => <tr key={s.id}><td>{s.id}</td><td>{s.title}{s.issues.length > 0 && <ul className="muted">{s.issues.map((i, k) => <li key={k}>{i}</li>)}</ul>}</td><td>{s.tier}</td><td>{s.dependsOn}</td><td>{s.state}</td><td>{s.model}</td><td>{s.attempts}</td><td>{s.checks}</td><td>{s.review}</td></tr>)}</tbody></table></div></details>}
        {u && <details><summary>Usage · {u.calls}/{u.maxCalls} model calls · {u.tokens.toLocaleString()} tokens reported{u.unreported ? ` (${u.unreported} call(s) reported no usage)` : ''}</summary><ul>{u.models.map(m => <li key={m.model}>{m.model}: {m.calls} call(s), {m.tokens} tokens, avg {m.avgLatencyMs ?? '—'} ms{m.failures ? `, ${m.failures} failed` : ''}</li>)}</ul>
          <details><summary>Call ledger (last {run.calls.length})</summary><ul className="run-ledger">{run.calls.map((c, i) => <li key={i}>{new Date(c.at).toLocaleTimeString()} · {c.role}{c.subtaskId ? ` ${c.subtaskId}` : ''} · {c.provider || '—'} · {c.model || '—'} · {c.latencyMs ?? '—'} ms · {c.tokens ?? 'n/a'} tok · {c.result}{c.routing ? ` · ${c.routing}` : ''}</li>)}</ul></details></details>}
        {run.skills && <details><summary>Skills consulted</summary><pre className="muted">{JSON.stringify(run.skills, null, 1).slice(0, 2500)}</pre></details>}
        {run.reviews.length > 0 && <details><summary>Independent reviews ({run.reviews.length})</summary><ul>{run.reviews.map((rv, i) => <li key={i}>{rv.reviewer.provider} · {rv.reviewer.model} · {rv.independent ? 'independent of the authors' : 'NOT independent'} · coverage {rv.coverage}: {rv.subtasks.map(s => `${s.id}=${s.verdict}`).join(', ')}</li>)}</ul></details>}
        {run.verification && <p role="status"><b>Verification:</b> {verificationText(run.verification)}</p>}
        <details><summary>Completion criteria</summary><ul>{criteriaRows(run).map(c => <li key={c.id}><b>{c.status}</b> · {c.id.replaceAll('_', ' ')} — {c.detail}</li>)}</ul></details>
        {preview && <div role="group" aria-label="Preview of proposed changes" className="ws-confirm"><h4>Proposed changes ({preview.items.length} file(s)) — not applied yet</h4><p className="muted">{preview.provenance.proves} {preview.provenance.doesNotProve}</p>
          {preview.items.map(i => <details key={i.path}><summary><code>{i.path}</code> · {i.action} · {bytesLabel(i.bytes)}</summary><pre className="run-pre">{i.preview}{i.truncated ? '\n… (preview truncated; the full content is applied)' : ''}</pre></details>)}
          {preview.rejected?.length > 0 && <p role="alert">Excluded (outside approved scope): {preview.rejected.map(x => x.path).join(', ')}</p>}
          <label className="run-ack"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)}/> I reviewed these changes and approve applying them to the working copy{run.verification?.kind !== 'independent_review_passed' ? ' (they are NOT independently verified)' : ''}.</label>
          <button disabled={!!busy || !ack || !!preflightApply(preview, run)} onClick={apply}>Apply approved changes</button></div>}
        {run.applied && <p>Applied in batch <code>{run.applied.batchId}</code>{run.applied.complete ? '' : ' (partial)'} — use “Release” below to package a ZIP with manifest, then download it.</p>}
        {['completed', 'awaiting_approval'].includes(run.state) && <div className="ws-confirm" role="group" aria-label="Final Vercel deploy approval"><label className="run-ack"><input type="checkbox" checked={deployAck} onChange={e => setDeployAck(e.target.checked)}/> I reviewed this finished run and explicitly approve final Vercel deployment (Level 3 — notifies tablet).</label><button disabled={!!busy || !deployAck} onClick={approveDeploy}>Approve final Vercel deploy</button></div>}
      </div>}
      <ConfirmDialog open={confirmCancel} danger title="Cancel this run?" body="Work already produced stays in the run record, but nothing more will happen. A cancelled run cannot be resumed." confirmLabel="Cancel run" cancelLabel="Keep run" onCancel={() => setConfirmCancel(false)} onConfirm={() => { setConfirmCancel(false); doStep('cancel'); }}/>
    </fieldset>);
}
