import React, { useCallback, useEffect, useState } from 'react';
import RunPanel from './RunPanel.jsx';
import { artifactRole, artifactMime, artifactLabel, bytesLabel, validateUpload, sha256Hex, toBase64, fromBase64, reasonText, evidenceText, changeCounts, parseScope, canEditPath, fileApi } from './lib/mission-client.js';
import { submitCoreTask } from './lib/core-client.js';
// Mission workspace: upload -> inspect/store -> working copy -> plan/approve -> edit -> review -> release -> download. Every control calls a real /api/missions action; nothing here runs uploaded code.
const saveBlob = (name, b64, type) => { const url = URL.createObjectURL(new Blob([fromBase64(b64)], { type })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url); };
export default function MissionWorkspace({ api, mission, onChanged }) {
  const f = React.useMemo(() => fileApi(api), [api]); const id = mission.id;
  const [msg, setMsg] = useState(null); const [busy, setBusy] = useState(''); const [arts, setArts] = useState([]); const [usage, setUsage] = useState(null); const [storage, setStorage] = useState(null);
  const [pick, setPick] = useState(null); const [pickSha, setPickSha] = useState(''); const [inspection, setInspection] = useState(null);
  const [ws, setWs] = useState(null); const [wsId, setWsId] = useState(''); const [ev, setEv] = useState(null); const [plans, setPlans] = useState([]);
  const [summary, setSummary] = useState(''); const [scopeText, setScopeText] = useState('src/'); const [file, setFile] = useState(''); const [content, setContent] = useState(''); const [orig, setOrig] = useState('');
  const [reviewer, setReviewer] = useState(''); const [verdict, setVerdict] = useState('PASS'); const [confirmClean, setConfirmClean] = useState(false); const [ctxInfo, setCtxInfo] = useState(null); const [lastTask, setLastTask] = useState(''); const [pipe, setPipe] = useState(null); const [ana, setAna] = useState(null); const [taskSel, setTaskSel] = useState(''); const [corePv, setCorePv] = useState(null); const [corePick, setCorePick] = useState({});
  const run = async (label, fn) => { setBusy(label); setMsg(null); try { const r = await fn(); return r; } catch (e) { setMsg({ kind: 'error', text: `${e.message}${e.code ? ` (${e.code})` : ''}` }); return null; } finally { setBusy(''); } };
  const refreshArts = useCallback(async () => { try { const d = await f.artifacts(id); setArts(d.artifacts || []); setUsage(d.usage); setStorage(d.storage); } catch (e) { setMsg({ kind: 'error', text: e.message }); } }, [f, id]);
  const refreshWs = useCallback(async (w = wsId) => { if (!w) return; try { const s = await f.status(id, w); setWs(s.workspace); const c = await f.changeStatus(id, w); setEv(c.evidence); setPlans(c.state.plans); } catch (e) { setMsg({ kind: 'error', text: e.message }); } }, [f, id, wsId]);
  useEffect(() => { refreshArts(); }, [refreshArts]);
  const choose = async e => { const file0 = e.target.files?.[0]; setInspection(null); setPickSha(''); const err = validateUpload(file0); if (err) { setPick(null); setMsg({ kind: 'error', text: err }); return; } setMsg(null); setPick(file0); setPickSha(await sha256Hex(await file0.arrayBuffer())); };
  const upload = () => run('Inspecting and storing', async () => { const buf = await pick.arrayBuffer(); const r = await f.storeInput(id, pick.name, toBase64(buf), pickSha); setInspection(r.artifact); setMsg({ kind: 'ok', text: `Stored ${r.artifact.name} (${bytesLabel(r.artifact.size)}) — checksum verified after write. Not executed.` }); await refreshArts(); onChanged?.(); });
  const makeWs = blobId => run('Creating working copy', async () => { const r = await f.createWorkspace(id, blobId); setWsId(r.workspace.id); setWs(r.workspace); setMsg({ kind: 'ok', text: r.workspace.duplicate ? 'Working copy already existed; reused.' : 'Working copy created. The original archive is unchanged.' }); await refreshWs(r.workspace.id); });
  const openFile = p => run('Opening file', async () => { const r = await f.read(id, wsId, p); setFile(p); setContent(r.content); setOrig(r.content); });
  const activePlan = [...plans].reverse().find(p => p.status === 'approved'); const pending = plans.filter(p => p.status === 'proposed');
  const propose = () => run('Proposing plan', async () => { await f.propose(id, wsId, summary, parseScope(scopeText)); setSummary(''); await refreshWs(); });
  const decide = (pid, reject) => run('Recording decision', async () => { await f.approve(id, wsId, pid, reject); await refreshWs(); });
  const linked = (mission.linkedTasks || []).map(l => l.taskId); const coreTask = taskSel || activePlan?.proposer?.taskId || lastTask || linked[linked.length - 1] || '';
  const loadPipe = () => run('Reading pipeline status', async () => { const r = await f.pipeline(id, wsId); setPipe(r.pipeline); });
  const loadAna = () => run('Analysing project (static, nothing is run)', async () => { const r = await f.analyze(id, wsId); setAna(r.analysis); });
  const previewCore = () => run('Previewing CORE contents', async () => { const r = await f.previewCore(id, wsId, activePlan.id, coreTask); setCorePv(r.preview); setCorePick(Object.fromEntries(r.preview.items.filter(i => i.action !== 'unchanged').map(i => [i.path, true]))); });
  const applyCore = () => run('Applying reviewed CORE contents', async () => { const chosen = corePv.items.filter(i => corePick[i.path]); const r = await f.applyCore(id, wsId, activePlan.id, corePv.source.taskId, chosen.map(i => ({ path: i.path, newSha: i.newSha, baseSha: i.baseSha }))); setMsg({ kind: 'ok', text: r.applied?.duplicate ? 'Already applied; nothing changed.' : `Applied ${r.applied.edits.length} file(s) from the CORE task record (checksums matched what you reviewed). This is NOT verification: review is still required.` }); setCorePv(null); await refreshWs(); });
  const save = () => run('Saving edit', async () => { await f.edit(id, wsId, activePlan.id, file, content); setOrig(content); setMsg({ kind: 'ok', text: `Saved ${file}. Earlier reviews are now stale.` }); await refreshWs(); });
  const sendReview = () => run('Recording review', async () => { await f.review(id, wsId, activePlan.id, reviewer, verdict, ''); await refreshWs(); });
  const getCtx = () => run('Preparing CORE context', async () => { const c = await f.coreContext(id, wsId); setCtxInfo(c.context.length); return c; });
  const askCore = () => run('Asking CORE', async () => { const c = await f.coreContext(id, wsId); setCtxInfo(c.context.length); const t = await submitCoreTask(globalThis.fetch.bind(globalThis), { request: `Propose a scoped implementation plan for this mission: ${mission.objective || mission.title}. Do not execute anything; list the files you would change.`, context: c.context }); await f.linkTask(id, t.task.id); onChanged?.(); await bridge(t.task.id, t.task.state); });
  const bridge = async (taskId, state) => { if (state !== 'completed') { setMsg({ kind: 'warn', text: `CORE task ${taskId} is "${state}". No plan was created${state === 'awaiting_approval' ? ' — approve its pending action in the CORE workspace first, then press "Create plan from CORE result"' : ''}.` }); setLastTask(taskId); return; } setLastTask(taskId); try { await f.planFromTask(id, wsId, taskId); setMsg({ kind: 'ok', text: `Plan created from CORE task ${taskId}. It is a PROPOSAL: review its scope and approve or reject it below.` }); await refreshWs(); } catch (e) { setMsg({ kind: 'error', text: `${e.message}${e.code ? ` (${e.code})` : ''}${e.details ? ': ' + JSON.stringify(e.details).slice(0, 200) : ''}` }); } };
  const fromTask = () => run('Creating plan from CORE result', () => bridge(lastTask, 'completed'));
  const askReview = () => run('Asking CORE to review', async () => { const dg = ev.digest.slice(0, 16); const names = [...(ws.changes?.modified || []), ...(ws.changes?.created || [])].slice(0, 5); const ctx = []; for (const n of names) { try { const r = await f.read(id, wsId, n); ctx.push({ label: n.slice(0, 60), text: r.content.slice(0, 1500) }); } catch { /* skip unreadable */ } } const t = await submitCoreTask(globalThis.fetch.bind(globalThis), { request: `Independent review of the changed files for plan ${activePlan.id}. Judge correctness and risk only; do not modify anything. version digest:${dg}`, context: ctx }); await f.linkTask(id, t.task.id); if (t.task.state !== 'completed') { setMsg({ kind: 'warn', text: `Reviewer task is "${t.task.state}"; no review was recorded.` }); return; } await f.reviewByTask(id, wsId, activePlan.id, t.task.id); await refreshWs(); setMsg({ kind: 'ok', text: 'CORE reviewer task recorded (verdict derived from its evidence).' }); });
  const reconcile = (bid, mode) => run('Reconciling edit batch', async () => { await f.reconcile(id, wsId, bid, mode); await refreshWs(); });
  const release = () => run('Packaging and verifying', async () => { const r = await f.release(id, wsId); setMsg({ kind: 'ok', text: `Release verified: ${r.release.fileCount} files, ${bytesLabel(r.release.size)}, sha256 ${r.release.sha256.slice(0, 12)}… Not deployed.` }); await refreshArts(); onChanged?.(); });
  const dl = a => run('Downloading', async () => { const d = await f.download(id, a.blobId); saveBlob(a.name, d.contentBase64, artifactMime(a)); });
  const clean = () => run('Cleaning up', async () => { await f.cleanup(id); setConfirmClean(false); setWs(null); setWsId(''); setEv(null); setPlans([]); setFile(''); setMsg({ kind: 'ok', text: 'Stored bytes and working copies for this mission were deleted.' }); await refreshArts(); });
  const inputs = arts.filter(a => artifactRole(a) === 'input_archive'), outs = arts.filter(a => artifactRole(a) !== 'input_archive'); const dirty = content !== orig; const editable = file && canEditPath(activePlan, file);
  return (
    <div className="ws-panel" aria-busy={!!busy}>
      <h4>Project workspace</h4>
      {storage && <p className="muted">Storage: {storage.durable ? 'persistent on this host only' : 'temporary'} — not globally durable. {storage.note}</p>}
      {busy && <p role="status">{busy}…</p>}{msg && <p role={msg.kind === 'error' ? 'alert' : 'status'} className={`ws-msg ws-${msg.kind}`}>{msg.kind === 'error' ? 'Error: ' : msg.kind === 'warn' ? 'Notice: ' : ''}{msg.text}</p>}
      <fieldset disabled={!!busy}><legend>1 · Upload project ZIP (up to 3 MB)</legend>
        <label>Project archive <input type="file" accept=".zip,application/zip" onChange={choose}/></label>
        {pick && <p>File: <b>{pick.name}</b> · {bytesLabel(pick.size)} · sha256 <code>{pickSha ? pickSha.slice(0, 16) + '…' : 'computing…'}</code></p>}
        <button disabled={!pick || !pickSha} onClick={upload}>Inspect and store</button>
        {inspection && <p className="muted">Stored version {inspection.version} as {inspection.status}. Contents were not executed.</p>}
      </fieldset>
      <fieldset disabled={!!busy}><legend>2 · Stored inputs</legend>
        {!inputs.length && <p className="muted">No stored project yet.</p>}
        {inputs.map(a => <div key={a.blobId} className="ws-row"><span>{a.name} v{a.version} · {bytesLabel(a.size)} · <code>{a.sha256.slice(0, 12)}…</code> · {a.status}</span><button onClick={() => makeWs(a.blobId)}>Create working copy</button></div>)}
        {usage && <p className="muted">Mission storage: {usage.count} artifacts · {bytesLabel(usage.bytes)} of {bytesLabel(usage.limits.maxMissionBytes)}</p>}
      </fieldset>
      {ws && <fieldset disabled={!!busy}><legend>3 · Working copy {ws.id} ({ws.status})</legend>
        <p>{ws.inventory?.structure?.fileCount} files · {ws.inventory?.framework || ws.inventory?.languages && Object.keys(ws.inventory.languages).join(', ') || 'unknown stack'} · package manager {ws.inventory?.packageManager || 'none'} · scripts: {(ws.inventory?.scripts || []).join(', ') || 'none'} · tests: {ws.inventory?.tests?.count ?? 0}</p>
        <p className="muted">{ws.inventory?.note}</p>
        {!!ws.inventory?.securityConcerns?.length && <div role="alert"><b>Security notes</b><ul>{ws.inventory.securityConcerns.map((c, i) => <li key={i}>{c.path}: {reasonText(c.concern)} → {c.action.replaceAll('_', ' ')}</li>)}</ul></div>}
        <details><summary>Excluded or rejected ({ws.excluded?.length || 0})</summary><ul>{(ws.excluded || []).map((x, i) => <li key={i}><code>{x.path}</code> — {reasonText(x.reason)}</li>)}</ul></details>
        {ws.changes && <p>Changes: {Object.entries(changeCounts(ws.changes)).map(([k, v]) => `${v} ${k}`).join(' · ')}</p>}
        <details><summary>Files ({ws.files?.length || 0})</summary><ul className="ws-files">{(ws.files || []).map(x => <li key={x.path}><button className="linklike" onClick={() => openFile(x.path)} aria-label={`Open ${x.path}`}>{x.path}</button> <span className="muted">{bytesLabel(x.size)}{ws.changes?.modified.includes(x.path) ? ' · modified' : ws.changes?.created.includes(x.path) ? ' · new' : ''}</span></li>)}</ul></details>
        {!!ws.changes?.deleted.length && <p className="muted">Deleted: {ws.changes.deleted.join(', ')}</p>}
      </fieldset>}
      {ws && <fieldset disabled={!!busy}><legend>4 · Plan, approval and CORE</legend>
        <div className="mission-actions"><button onClick={getCtx}>Preview CORE context</button><button onClick={askCore}>Ask CORE for a plan</button>{lastTask && <button onClick={fromTask}>Create plan from CORE result</button>}</div>
        {ctxInfo != null && <p className="muted">CORE receives {ctxInfo} bounded, secret-filtered items — never the whole project.</p>}
        <label>Plan summary <textarea value={summary} onChange={e => setSummary(e.target.value)} rows={2} maxLength={2000}/></label>
        <label>Allowed scope (one path per line; end a folder with /) <textarea value={scopeText} onChange={e => setScopeText(e.target.value)} rows={2}/></label>
        <button disabled={summary.trim().length < 3} onClick={propose}>Submit plan for approval</button>
        {pending.map(p => <div key={p.id} className="ws-row" role="group" aria-label="Plan awaiting approval"><span><b>{p.summary}</b> · proposed by {p.proposer?.kind === 'core_task' ? `CORE task ${p.proposer.taskId}` : 'you'} · scope: {p.scope.join(', ')}{p.extra && <> · modify: {p.extra.files_to_modify.join(', ') || 'none'} · create: {p.extra.files_to_create.join(', ') || 'none'} · delete: none (never inferred)</>}</span><button onClick={() => decide(p.id, false)}>Approve this plan</button><button onClick={() => decide(p.id, true)}>Reject</button></div>)}
        {activePlan ? <p>Approved plan: <b>{activePlan.summary}</b> · edits allowed only in {activePlan.scope.join(', ')}</p> : <p className="muted">No approved plan: editing is locked.</p>}
      </fieldset>}
      {ws && <fieldset disabled={!!busy}><legend>Project pipeline</legend>
        <p className="muted">Each step is derived from recorded evidence. Tests need an approved sandbox (BLOCKED) and deployment is never performed here.</p>
        <button onClick={loadPipe}>Show pipeline status</button> <button onClick={loadAna}>Analyse project (static)</button>
        {pipe && <ol aria-label="Pipeline steps">{pipe.steps.map(x => <li key={x.id}><b>{x.status}</b> — {x.label}<div className="muted">{x.detail}</div></li>)}</ol>}
        {pipe?.nextStep && <p role="status">Next: {pipe.nextStep.id}{pipe.nextStep.action ? ` (${pipe.nextStep.action})` : ''} — {pipe.nextStep.detail}</p>}
        {ana && <div aria-label="Project analysis"><p>Stack: {ana.facts.frameworks.map(x => x.name).join(', ') || 'not detected'} · package manager: {ana.facts.packageManager || 'unknown'} · tests: {ana.facts.tests.count} · env variable names: {ana.facts.envVars.names.length}</p>
          {ana.risks.length > 0 && <ul aria-label="Project risks">{ana.risks.map(r => <li key={r.id}><b>{r.severity}</b> {r.detail}</li>)}</ul>}
          <p className="muted">Not known: {ana.unknown.join('; ')}</p></div>}
      </fieldset>}
      {ws && activePlan && <RunPanel api={api} missionId={id} wsId={wsId} plan={activePlan} onChanged={() => refreshWs()}/>}
      {ws && activePlan && <fieldset disabled={!!busy}><legend>4b · CORE-generated file contents</legend>
        {linked.length > 0 ? <label>CORE task (linked to this mission) <select value={coreTask} onChange={e => { setTaskSel(e.target.value); setCorePv(null); }}>{linked.map(t => <option key={t} value={t}>{t}</option>)}</select></label> : <p className="muted">No CORE task is linked to this mission yet. Ask CORE (step 4) or link a completed task first.</p>}
        <p className="muted">Contents are read by the server from the stored CORE task record, never from this page. Provenance proves the bytes match that record — not that they are correct or tested.</p>
        <button disabled={!coreTask} onClick={previewCore}>Preview CORE contents</button>
        {corePv && <div role="group" aria-label="CORE proposed files">
          {corePv.items.map(i => <div key={i.path} className="ws-row"><label><input type="checkbox" checked={!!corePick[i.path]} disabled={i.action === 'unchanged'} onChange={e => setCorePick(x => ({ ...x, [i.path]: e.target.checked }))}/> <b>{i.action}</b> {i.path} · {i.bytes} B · sha256 {i.newSha.slice(0, 12)}…</label><details><summary>Preview</summary><pre className="ws-pre">{i.preview}{i.truncated ? '\n… (truncated)' : ''}</pre></details></div>)}
          {corePv.rejected.length > 0 && <p className="muted">Not applicable ({corePv.rejected.length}): {corePv.rejected.map(r => `${r.path} (${r.reason})`).join(', ')}</p>}
          <button disabled={!Object.values(corePick).some(Boolean)} onClick={applyCore}>Apply selected reviewed files</button>
        </div>}
      </fieldset>}
      {ws && file && <fieldset disabled={!!busy}><legend>5 · Edit {file}</legend>
        <textarea aria-label={`Contents of ${file}`} className="ws-editor" value={content} onChange={e => setContent(e.target.value)} readOnly={!editable} rows={12} spellCheck={false}/>
        {!editable && <p className="muted">Read-only: this path is outside the approved scope or no plan is approved.</p>}
        <button disabled={!editable || !dirty} onClick={save}>Save change</button>
      </fieldset>}
      {ws && <fieldset disabled={!!busy}><legend>6 · Independent review and evidence</legend>
        {ev && <p><b>Evidence:</b> {evidenceText(ev.kind)}</p>}
        {ev && <p className="muted">Project tests/builds: {ev.deterministicChecks.status} — {ev.deterministicChecks.reason}</p>}
        {ev?.reviews?.map(r => <p key={r.id} className="muted">{r.reviewerType === 'core_task' ? `CORE reviewer task ${r.reviewerTaskId}${r.model ? ' (' + r.model + ')' : ' (model not recorded)'}` : `Human review${r.displayName ? ' by ' + r.displayName : ''} (your account, not independent)`}: {r.verdict}{r.independent === false && r.reviewerType === 'core_task' ? ' · same model as author — not counted' : ''}{r.stale ? ' · STALE (files changed since)' : ''}</p>)}
        {ev?.batches?.filter(b => ['pending', 'uncertain'].includes(b.status)).map(b => <div key={b.id} role="alert" className="ws-row"><span>Edit batch {b.id} has an unproven outcome ({b.files.map(x => x.path).join(', ')}).</span><button onClick={() => reconcile(b.id, 'verify')}>Verify applied</button><button onClick={() => reconcile(b.id, 'revert')}>Revert batch</button></div>)}
        {activePlan && <div className="ws-row"><button onClick={askReview} disabled={!ev?.edits?.length}>Ask CORE to review</button></div>}
        {activePlan && <div className="ws-row"><label>Your name (label only) <input value={reviewer} onChange={e => setReviewer(e.target.value)} maxLength={60}/></label><label>Verdict <select value={verdict} onChange={e => setVerdict(e.target.value)}>{['PASS', 'FAIL', 'CONFLICT', 'NOT TESTED'].map(v => <option key={v}>{v}</option>)}</select></label><button disabled={!reviewer.trim()} onClick={sendReview}>Record my own review</button></div>}
        <p className="muted">A CORE reviewer must be a different completed task bound to the current files. Your own review is recorded as human, not independent.</p>
      </fieldset>}
      {ws && <fieldset disabled={!!busy}><legend>7 · Release</legend>
        <button onClick={release} disabled={ev?.blocksRelease}>Package and verify release ZIP</button>{ev?.blocksRelease && <span role="alert"> Blocked by review result.</span>}
        {outs.map(a => <div key={a.blobId} className="ws-row"><span>{artifactLabel(a)}: {a.name} · {bytesLabel(a.size)} · sha256 <code>{a.sha256.slice(0, 12)}…</code> · {a.status} · mission {a.missionId}</span><button onClick={() => dl(a)}>Download</button></div>)}
        {!outs.length && <p className="muted">No release yet.</p>}
      </fieldset>}
      <fieldset disabled={!!busy}><legend>Cleanup</legend>
        {!confirmClean ? <button onClick={() => setConfirmClean(true)}>Delete stored files for this mission…</button> : <div role="alertdialog" aria-label="Confirm cleanup"><p>This permanently deletes the stored archives, working copies and releases on this server. Download anything you need first.</p><button onClick={clean}>Yes, delete</button><button onClick={() => setConfirmClean(false)}>Keep files</button></div>}
      </fieldset>
    </div>
  );
}
