import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { downloadWorkbook } from './lib/workbook-writer.js';
import { Activity, ArrowDown, ArrowUp, Bot, Check, ChevronDown, CircleCheck, ClipboardList, Clock3, Pause, Play, CircleHelp, Code2, FileDown, FileUp, Folder, GraduationCap, Image, LogOut, Menu, MessageSquare, Moon, MoreHorizontal, Plus, Send, Settings, ShieldCheck, Sparkles, SquarePen, Sun, Terminal, Trash2, X } from 'lucide-react';
import { createMission, missionProgress, stepCapability, stepStatus, CAPABILITY_LABELS, setMissionPaused, sortMissions, toggleMissionStep } from './lib/missions.js';
import BackendMissions from './BackendMissions.jsx';
import { buildChatPayload } from './lib/chat-payload.js';
import { submitCoreTask, taskView, approvalView, fetchTasks, fetchTask, coreAction, parseFiles, fetchModelCatalogue, routingSelection, reconcileSelection } from './lib/core-client.js';
import { WORKBOOK_READING, WORKBOOK_PARSER, WORKBOOK_READING_BLOCKED_MESSAGE } from './lib/security-flags.js';
import { describeProvider } from './lib/provider-status.js';
import { TOOL_REGISTRY, createToolRun, appendToolRun } from './lib/tool-engine.js';
import { planAgentTask, createAgentRunFromPlan, approveAgentRun, executeNextAgentStep, retryFailedAgentStep, getAgentRunProgress, restoreAgentRun } from './lib/orchestrator.js';
import { readLocalTextFile, readLocalSpreadsheetFile, inspectXlsxArchiveFile, validateXlsxWorkbookStructure } from './lib/local-files.js';
import { readChatAttachment, buildAttachmentPrompt, attachmentContextTotal, ATTACHMENT_LIMITS } from './lib/attachments.js';
import { mergeChats, mergeRecordsById, sanitizeAttachmentContext } from './lib/backup.js';
import './style.css';

const WORKSPACES = [
  { id: 'general', name: 'General AI', icon: Sparkles },
  { id: 'helper', name: 'ALLROUNDER HELPER', icon: GraduationCap },
  { id: 'aura', name: 'artistic.Aura', icon: Image },
  { id: 'coding', name: 'Personal Coding', icon: Code2 },
  { id: 'research', name: 'Research & Learning', icon: Folder }
];
const STORE = 'allrounder-ai-v1';
const uid = () => crypto.randomUUID();
const readStore = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } };
const saveStore = value => { try { localStorage.setItem(STORE, JSON.stringify(value)); return true; } catch { return false; } };

function Login({ onLogin, notice = '', usernameRequired = false }) {
  const [username, setUsername] = useState(''); const [password, setPassword] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function submit(e) { e.preventDefault(); setBusy(true); setError(''); try { const payload = usernameRequired ? { username, password } : { password }; const r = await fetch('/api/auth-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Sign in failed'); onLogin(); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  return <main className="login-screen"><div className="login-card"><div className="brand-mark"><Sparkles size={24}/></div><p className="eyebrow">PRIVATE AI WORKSPACE</p><h1>ALLROUNDER AI</h1><p className="muted">One focused workspace for your ideas, learning and projects.</p><form onSubmit={submit}>{usernameRequired&&<><label htmlFor="username">Username</label><input id="username" type="text" autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} placeholder="Enter your username" required/></>}<label htmlFor="password">Workspace password</label><input id="password" type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="Enter your private password" required/><button className="primary full" disabled={busy}>{busy?'Signing in…':'Continue'}</button></form>{notice&&<p className="muted" role="status">{notice}</p>}{error&&<p className="error">{error}</p>}<p className="tiny"><ShieldCheck size={13}/> Private access · Provider keys stay on the server</p></div></main>;
}

function ToolLab({ runs, onRun }) {
  const [toolId, setToolId] = useState(TOOL_REGISTRY[0].id);
  const [input, setInput] = useState('');
  const [latest, setLatest] = useState(null);
  const selected = TOOL_REGISTRY.find(tool => tool.id === toolId) || TOOL_REGISTRY[0];
  function submit(e) { e.preventDefault(); const run = onRun(toolId, input); setLatest(run); }
  return <section className="tool-lab"><div className="tool-lab-heading"><div><p className="eyebrow">DETERMINISTIC TOOLS</p><h2>Local Tool Engine</h2><p className="muted">Run bounded, predictable tools on this device. No AI tokens, network calls, shell commands or external changes.</p></div><span className="tool-count">{runs.length} saved runs</span></div><form className="tool-lab-form" onSubmit={submit}><label>Choose a tool<select value={toolId} onChange={e => { setToolId(e.target.value); setLatest(null); }} >{TOOL_REGISTRY.map(tool => <option value={tool.id} key={tool.id}>{tool.name}</option>)}</select><small>{selected.description}</small></label><label>{selected.inputLabel}<textarea value={input} onChange={e => setInput(e.target.value)} placeholder={selected.placeholder} rows={5} maxLength={50000} required/></label><div className="tool-lab-actions"><small>Maximum input: 50,000 characters</small><button className="primary" type="submit">Run local tool</button></div></form>{latest && <div className={`tool-result ${latest.status}`}><div className="tool-result-head"><b>{latest.toolName}</b><span>{latest.status === 'completed' ? 'Completed' : 'Failed'}</span></div>{latest.status === 'completed' ? <><p>{latest.output.summary}</p>{latest.output.text && <pre>{latest.output.text}</pre>}<pre>{JSON.stringify(latest.output.data, null, 2)}</pre></> : <p>{latest.error}</p>}</div>}<details className="tool-history"><summary>Recent tool runs ({runs.length})</summary>{runs.length ? <ol>{[...runs].reverse().slice(0, 10).map(run => <li key={run.id}><div><b>{run.toolName}</b><span className={run.status}>{run.status}</span></div><time>{new Date(run.createdAt).toLocaleString()}</time><small>{run.status === 'completed' ? run.output?.summary : run.error}</small></li>)}</ol> : <p className="muted">No tool runs yet.</p>}</details></section>;
}

function AgentLab({ runs, onCreate, onUpdate, onToolRun }) {
  const [goal, setGoal] = useState('Analyze this text');
  const [payload, setPayload] = useState('Paste the text or data for the local agent here.');
  const [selectedId, setSelectedId] = useState(null);
  const [error, setError] = useState('');
  const [fileName, setFileName] = useState('');
  const [planningBusy, setPlanningBusy] = useState(false);
  const filePicker = useRef(null);
  const selected = (runs || []).find(run => run.id === selectedId) || (runs || [])[0] || null;
  async function loadLocalFile(file) {
    if (!file) return; setError('');
    try { const loaded = file.name.toLowerCase().endsWith('.xlsx') ? await readLocalSpreadsheetFile(file, WORKBOOK_READING.enabled ? WORKBOOK_PARSER : null) : await readLocalTextFile(file); setPayload(loaded.text); setFileName(`${loaded.name} · ${loaded.bytes.toLocaleString()} bytes${loaded.sheets ? ` · ${loaded.sheets.length} sheet(s)` : ''}`); }
    catch (err) { setError(err.message); }
  }
  function createPlan(e) {
    e.preventDefault(); setError('');
    try { const run = planAgentTask({ goal, input: payload }); onCreate(run); setSelectedId(run.id); }
    catch (err) { setError(err.message); }
  }
  async function createAiPlan() {
    setError('');
    if (payload.length > 30000) { setError('AI-assisted planning accepts up to 30,000 characters. Shorten the input or use local planning.'); return; }
    setPlanningBusy(true);
    try {
      const response = await fetch('/api/agent-plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal, input: payload }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { const e = new Error([data.error || 'AI-assisted planning failed.', data.hint].filter(Boolean).join(' ')); e.code = data.code; throw e; }
      const run = createAgentRunFromPlan({ goal, input: payload, steps: data.steps, summary: data.summary });
      run.planningProvider = data.provider || ''; run.planningModel = data.model || '';
      onCreate(run); setSelectedId(run.id);
    } catch (err) { setError(`${err.message}${err.code ? ` (${err.code})` : ''} No tools were executed and nothing was changed. Deterministic planning is still available.`); }
    finally { setPlanningBusy(false); }
  }
  function update(run, fn) { onUpdate(run.id, fn); }
  function approve() { if (selected) update(selected, current => approveAgentRun(current)); }
  function executeNext() {
    if (!selected) return;
    try { const result = executeNextAgentStep(selected); update(selected, () => result.run); onToolRun(result.toolRun); setError(''); }
    catch (err) { setError(err.message); }
  }
  function retry() { if (selected) update(selected, current => retryFailedAgentStep(current)); }
  const progress = selected ? getAgentRunProgress(selected) : { completed: 0, total: 0, percent: 0 };
  return <section className="agent-lab">
    <div className="tool-lab-heading"><div><p className="eyebrow">BOUNDED AGENT EXECUTION</p><h2>ALLROUNDER CORE · Local Orchestrator</h2><p className="muted">Turns a supported request into an inspectable plan, waits for your approval, then executes one allowlisted local tool at a time.</p></div><span className="tool-count">{(runs || []).length} saved plans</span></div>
    <form className="agent-form" onSubmit={createPlan}><label>What should the agent do?<input value={goal} onChange={e => setGoal(e.target.value)} maxLength={240} placeholder="e.g. Convert my notes to bullets and analyze them" required/></label><label>Input data<textarea value={payload} onChange={e => { setPayload(e.target.value); setFileName(''); }} maxLength={50000} rows={5} placeholder="Paste text, JSON or CSV data…" required/></label><div className="agent-file-row"><input ref={filePicker} type="file" accept=".txt,.md,.json,.csv,.xlsx,text/plain,text/markdown,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={e => { loadLocalFile(e.target.files?.[0]); e.target.value=''; }}/><button className="secondary" type="button" onClick={() => filePicker.current?.click()}><FileUp size={15}/> Read local file</button><small>{fileName || 'TXT · MD · JSON · CSV (50 KB) · XLSX (1 MB) · browser-only extraction'}</small></div><p className="agent-network-note">Privacy: local planning stays on this device. Choosing AI-assisted planning sends the goal and input (including extracted file text) to your configured AI gateway; provider terms and quotas apply.</p><div className="tool-lab-actions"><small>Local tools: 50,000 characters · AI planning: 30,000 characters · No shell or external actions</small><div className="agent-plan-actions"><button className="secondary" type="submit" disabled={planningBusy}>Create local plan</button><button className="primary" type="button" onClick={createAiPlan} disabled={planningBusy||!goal.trim()||!payload.trim()}>{planningBusy?'Asking configured AI…':'Ask AI to draft plan'}</button></div></div></form>
    {error && <p className="agent-error" role="alert">{error}</p>}
    {(runs || []).length > 0 && <label className="agent-select-label">Previous plans<select value={selected?.id || ''} onChange={e => setSelectedId(e.target.value)}>{[...runs].slice().reverse().map(run => <option key={run.id} value={run.id}>{run.goal.slice(0, 70)} · {run.status}</option>)}</select></label>}
    {selected && <div className="agent-plan"><div className="agent-plan-head"><div><span className={`agent-status ${selected.status}`}>{selected.status.replaceAll('_', ' ')}</span><h3>{selected.goal}</h3></div><b>{progress.percent}%</b></div><div className="progress-track"><span style={{ width: `${progress.percent}%` }}/></div><p className="agent-disclaimer">{selected.planningMode === 'ai_assisted' ? `AI-assisted draft${selected.planningProvider ? ` · ${selected.planningProvider}` : ''}${selected.planningModel ? ` · ${selected.planningModel}` : ''}. Every step was checked against the local allowlist. No steps ran when this plan was created.` : 'Plan generated by deterministic intent rules. It is not an LLM-generated plan. No steps ran when this plan was created.'}</p>
      <ol className="agent-steps">{selected.steps.map((step, index) => <li key={step.id}><div className="agent-step-top"><b>{index + 1}. {step.toolName}</b><span className={`agent-status ${step.status}`}>{step.status}</span></div><p>{step.purpose}</p>{step.result && <><small>{step.result.summary}</small>{step.result.text && <pre>{step.result.text}</pre>}{step.result.data && <pre>{JSON.stringify(step.result.data, null, 2)}</pre>}</>}{step.error && <p className="agent-error">{step.error}</p>}</li>)}</ol>
      <div className="agent-controls">{selected.status === 'awaiting_approval' && <button className="primary" onClick={approve}>Approve this plan</button>}{selected.status === 'approved' && <button className="primary" onClick={executeNext}>Run next step</button>}{selected.status === 'failed' && <button className="secondary" onClick={retry}>Retry failed step</button>}{selected.status === 'completed' && <span className="agent-success"><CircleCheck size={15}/> All planned steps verified successful</span>}</div>
      <details className="mission-audit"><summary>Execution events · {(selected.events || []).length}</summary><ol>{[...(selected.events || [])].slice().reverse().map(event => <li key={event.id}><span>{event.type.replaceAll('_', ' ')}</span><time>{new Date(event.createdAt).toLocaleString()}</time><small>{event.message}</small></li>)}</ol></details>
    </div>}
    <p className="mission-footnote"><ShieldCheck size={14}/> Only four allowlisted local tools can be planned · User approval required · One step per click · AI drafts cannot execute arbitrary code, access the network, or change external systems</p>
  </section>;
}


function CoreWorkspace() {
  const [request, setRequest] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [tasks, setTasks] = useState([]); const [selectedId, setSelectedId] = useState(null); const [storage, setStorage] = useState(null);
  const [workspaces, setWorkspaces] = useState([]); const [wsId, setWsId] = useState(''); const [wsFiles, setWsFiles] = useState('');
  const [tokens, setTokens] = useState({}); const [acting, setActing] = useState(''); const [now, setNow] = useState(Date.now()); const [loaded, setLoaded] = useState(false);
  const [rMode, setRMode] = useState('auto'); const [rProv, setRProv] = useState(''); const [rModel, setRModel] = useState(''); const [catalogue, setCatalogue] = useState([]); const [catState, setCatState] = useState('idle'); const [catError, setCatError] = useState(''); const [rNotice, setRNotice] = useState('');
  const ctl = useRef(null);
  const loadCatalogue = async () => { setCatState('loading'); setCatError(''); try { const list = await fetchModelCatalogue(fetch); setCatalogue(list); const rec = reconcileSelection({ providerId: rProv, model: rModel }, list); setRProv(rec.providerId); setRModel(rec.model); setRNotice(rec.notice); setCatState('ready'); } catch (e) { setCatError(e.message); setCatState('error'); } };
  useEffect(() => { loadCatalogue(); }, []);
  const routing = routingSelection({ mode: rMode, providerId: rProv, model: rModel }, catalogue); const provModels = catalogue.find(p => p.id === rProv)?.models || [];
  const selected = tasks.find(t => t.id === selectedId) || tasks[0]; const view = selected ? taskView(selected) : null;
  const upsert = task => setTasks(old => [task, ...old.filter(t => t.id !== task.id)].sort((a, b) => b.createdAt - a.createdAt).slice(0, 30));
  const keepTokens = task => { const add = Object.fromEntries((task.approvalRequests || []).filter(a => a.token).map(a => [a.id, a.token])); if (Object.keys(add).length) setTokens(old => ({ ...old, ...add })); };
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { let off = false; fetchTasks(fetch).then(d => { if (off) return; setTasks(d.tasks); setStorage(d.storage); setWorkspaces(d.workspaces); setLoaded(true); }).catch(e => { if (!off) { setError(e.message); setLoaded(true); } }); return () => { off = true; }; }, []);
  // After a reload the one-time tokens are gone from memory: ask the server to re-sign the SAME pending approvals for this session.
  useEffect(() => { if (selected?.state === 'awaiting_approval' && (selected.approvalRequests || []).some(a => a.status === 'pending' && !tokens[a.id])) fetchTask(fetch, selected.id).then(d => { keepTokens(d.task); upsert(d.task); }).catch(() => {}); }, [selected?.id, selected?.state]);
  async function run(e) {
    e.preventDefault(); if (busy || request.trim().length < 3) return;
    setBusy(true); setError(''); ctl.current = new AbortController();
    const files = parseFiles(wsFiles);
    if (!routing.ok) { setError(routing.error); setBusy(false); return; }
    try { const data = await submitCoreTask(fetch, { request, ...routing.fields, ...(wsId ? { workspace: { id: wsId, files } } : {}) }, { signal: ctl.current.signal }); keepTokens(data.task); upsert({ ...data.task, explanation: data.explanation }); setSelectedId(data.task.id); if (data.storage) setStorage(data.storage); setRequest(''); }
    catch (err) { setError(err.name === 'AbortError' ? 'Request stopped. Your text is kept. If CORE had already started, use Cancel on the task or check History.' : err.message); }
    finally { setBusy(false); ctl.current = null; }
  }
  async function act(action, approval) {
    if (acting || !selected) return; setActing(`${action}:${approval?.id || selected.id}`); setError('');
    try { const d = await coreAction(fetch, { action, taskId: selected.id, ...(approval ? { approvalId: approval.id, token: tokens[approval.id] } : {}) }); upsert({ ...d.task, explanation: d.explanation }); }
    catch (err) { setError(err.message); try { const d = await fetchTask(fetch, selected.id); upsert(d.task); } catch { /* keep the error shown */ } }
    finally { setActing(''); }
  }
  const inFlight = state => ['created', 'planned', 'running', 'verifying'].includes(state);
  return <section className="agent-lab core-ws">
    <div className="tool-lab-heading"><h2>CORE — multi-agent tasks</h2><p>CORE picks only the specialists a task needs. Specialists return structured results and verification checks them. Reading a project file needs your approval each time; nothing is written, deleted or run.</p></div>
    {storage && <p className="muted" role="status">{storage.durable ? 'Task history is saved by the server.' : 'Task history is kept in this server instance’s memory only — it is not durable and may disappear.'}{storage.globalIdempotency ? '' : storage.scope === 'same-host' ? ' Duplicate protection and one-time approvals are enforced on this server host only.' : ' Duplicate protection and one-time approvals are per server instance.'}</p>}
    <form className="agent-form" onSubmit={run}><label>What should CORE do?<textarea value={request} onChange={e => setRequest(e.target.value)} maxLength={4000} rows={4} placeholder="e.g. Research the latest Vite release notes, or: debug this error … (paste details)" /></label>
      {workspaces.length > 0 && <div className="core-ws-pick"><label>Project workspace (optional)<select value={wsId} onChange={e => setWsId(e.target.value)}><option value="">None</option>{workspaces.map(w => <option key={w} value={w}>{w}</option>)}</select></label>{wsId && <label>Files to read (one per line, up to 5; each needs your approval)<textarea value={wsFiles} onChange={e => setWsFiles(e.target.value)} rows={3} placeholder="src/main.js" /></label>}</div>}
      <fieldset className="core-routing" data-testid="core-routing"><legend>Model routing</legend>
        <label>Routing<select value={rMode} onChange={e => setRMode(e.target.value)} disabled={busy}><option value="auto">Smart auto</option><option value="manual">Manual provider + model</option></select></label>
        {rMode === 'manual' && <div className="manual-row">
          <label>Provider<select value={rProv} onChange={e => { setRProv(e.target.value); setRModel(''); setRNotice(''); }} disabled={busy || catState === 'loading'}><option value="">Choose provider</option>{catalogue.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label>Model<select value={rModel} onChange={e => { setRModel(e.target.value); setRNotice(''); }} disabled={busy || !rProv || catState === 'loading'}><option value="">Choose model</option>{provModels.map(m => <option key={m} value={m}>{m}</option>)}</select></label>
          <button type="button" className="text-btn" onClick={loadCatalogue} disabled={catState === 'loading'}>{catState === 'loading' ? 'Refreshing…' : 'Refresh models'}</button></div>}
        <small data-testid="routing-label" role="status">{catState === 'loading' ? 'Loading model list…' : routing.ok ? `Selected: ${routing.label}` : routing.error}</small>
        {rMode === 'manual' && catState === 'ready' && catalogue.length === 0 && <small className="agent-error">No providers are configured on the server, so manual selection is unavailable.</small>}
        {catState === 'error' && <small className="agent-error" role="alert">Could not load models: {catError} <button type="button" className="text-btn" onClick={loadCatalogue}>Retry</button></small>}
        {rNotice && <small className="agent-error" role="status">{rNotice}</small>}
      </fieldset>
      <div className="agent-plan-actions"><button className="primary" type="submit" disabled={busy || request.trim().length < 3}>{busy ? 'CORE is working…' : 'Run task'}</button>{busy && <button className="secondary" type="button" onClick={() => ctl.current?.abort()}>Stop waiting</button>}</div></form>
    {error && <p className="agent-error" role="alert">{error}</p>}
    {view && <div className="agent-plan"><div className="agent-plan-head"><div><span className={`agent-status ${view.state}`} data-testid="task-state">{view.label}</span><h3>{selected.request}</h3></div></div>
      {selected.explanation && <p className="muted">{selected.explanation}</p>}
      <p className="muted" data-testid="task-routing">{selected.routing?.mode === 'manual' ? `Routing: manual · ${selected.routing.providerId} · ${selected.routing.model} (no substitution)` : 'Routing: Smart auto'}</p>
      <ol className="agent-steps">{view.agents.map(a => <li key={a.id}><b>{a.id}</b> — {a.status}{a.error ? ` (${a.error})` : ''}</li>)}</ol>
      {(selected.toolCalls || []).length > 0 && <div className="schema"><b>Tool calls</b>{selected.toolCalls.map((t, i) => <span key={i}>{t.toolId}: {t.status}{t.error ? ` — ${t.error}` : ''}</span>)}</div>}
      {view.verification.length > 0 && <div className="schema"><b>Verification</b>{view.verification.map(v => <span key={v}>{v}</span>)}</div>}
      {view.message && <p>{view.message}</p>}
      {(selected.finalOutput?.results || []).map(r => <details key={r.agent} open><summary>{r.agent} result</summary><pre className="tool-output">{JSON.stringify(r.value, null, 2)}</pre></details>)}
      {(selected.approvalRequests || []).map(a => { const v = approvalView({ ...a, executable: a.executable && Boolean(tokens[a.id]) }, now); const live = selected.state === 'awaiting_approval' && v.status === 'pending';
        return <div className="warning-box approval-card" key={a.id} data-testid="approval-card"><b>Approval requested</b><dl><dt>Action</dt><dd>{v.action}</dd><dt>Requested by</dt><dd>{v.agent} agent</dd><dt>Task</dt><dd>{selected.id}</dd><dt>Reason</dt><dd>{v.reason}</dd><dt>Exact target</dt><dd><pre>{JSON.stringify(v.args)}</pre></dd><dt>Consequences</dt><dd>{v.consequences}</dd></dl>
          {!live ? <small data-testid="approval-status">Status: {v.status}. This approval can no longer be used.</small> : v.expired ? <small data-testid="approval-status">Expired — nothing will run.</small> : <small data-testid="approval-status">Expires in {v.secondsLeft}s · single use</small>}
          {live && <div className="agent-plan-actions"><button className="primary" disabled={!v.approveEnabled || Boolean(acting)} onClick={() => act('approve', a)}>{acting === `approve:${a.id}` ? 'Approving…' : 'Approve'}</button><button className="secondary" disabled={Boolean(acting)} onClick={() => act('reject', a)}>Reject</button></div>}</div>; })}
      {view.canCancel && !inFlight(selected.state) && <div className="agent-plan-actions"><button className="secondary" disabled={Boolean(acting)} onClick={() => act('cancel')}>Cancel task</button></div>}
    </div>}
    {loaded && tasks.length === 0 && <p className="muted">No tasks yet.</p>}
    {tasks.length > 1 && <div className="agent-history"><h3>History</h3>{tasks.map(t => <button key={t.id} className="secondary" onClick={() => setSelectedId(t.id)}>{taskView(t).label} · {String(t.request).slice(0, 48)}</button>)}</div>}
  </section>;
}

function MissionControl({ missions, workspace, onCreate, onUpdate, onDelete, toolRuns, onToolRun, agentRuns, onAgentCreate, onAgentUpdate }) {
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [stepsText, setStepsText] = useState('');
  const [showForm, setShowForm] = useState(false);
  const ordered = sortMissions(missions);
  const activeCount = missions.filter(m => m.status === 'active').length;
  const completedCount = missions.filter(m => m.status === 'completed').length;
  function submit(e) {
    e.preventDefault();
    try {
      const mission = createMission({ title, objective, steps: stepsText.split('\n'), workspace });
      onCreate(mission);
      setTitle(''); setObjective(''); setStepsText(''); setShowForm(false);
    } catch (error) { window.alert(error.message); }
  }
  return <section className="mission-page">
    <div className="mission-heading"><div><p className="eyebrow">EXECUTION CONTROL</p><h1>Mission Control</h1><p className="muted">Turn goals into trackable steps. Progress is saved on this device.</p></div><button className="primary mission-create" onClick={() => setShowForm(v => !v)}><Plus size={16}/>{showForm ? 'Close' : 'New mission'}</button></div>
    <BackendMissions localMissions={missions}/><div className="mission-stats"><div><span>Active</span><b>{activeCount}</b></div><div><span>Paused</span><b>{missions.filter(m => m.status === 'paused').length}</b></div><div><span>Completed</span><b>{completedCount}</b></div><div><span>Total missions</span><b>{missions.length}</b></div></div>
    {showForm && <form className="mission-form" onSubmit={submit}><div className="mission-form-head"><ClipboardList size={18}/><b>Define a mission</b></div><label>Mission title<input value={title} onChange={e => setTitle(e.target.value)} maxLength={100} placeholder="e.g. Build my personal AI workspace" required/></label><label>Desired outcome<textarea value={objective} onChange={e => setObjective(e.target.value)} maxLength={1000} rows={2} placeholder="What should be true when this mission is finished?"/></label><label>Actionable steps <small>One step per line · up to 30 steps</small><textarea value={stepsText} onChange={e => setStepsText(e.target.value)} rows={5} placeholder={'Inspect the current project\nImplement the smallest safe change\nRun tests and review the result'} required/></label><div className="mission-form-actions"><button type="button" className="secondary" onClick={() => setShowForm(false)}>Cancel</button><button type="submit" className="primary">Create mission</button></div></form>}
    {!ordered.length ? <div className="mission-empty"><div className="welcome-orb"><ClipboardList size={25}/></div><h2>No missions yet</h2><p className="muted">Create a mission with a clear outcome and practical steps. This first version tracks execution; it does not pretend an AI agent has completed work.</p><button className="secondary" onClick={() => setShowForm(true)}><Plus size={15}/> Create your first mission</button></div> : <div className="mission-list">{ordered.map(mission => { const progress = missionProgress(mission); return <article className="mission-card" key={mission.id}><div className="mission-card-top"><div className="mission-title-wrap"><span className={`mission-status ${mission.status}`}>{mission.status}</span><h2>{mission.title}</h2><p>{mission.objective || 'No outcome description added.'}</p></div><button className="icon-btn mission-delete" title="Delete mission" onClick={() => onDelete(mission.id)}><Trash2 size={16}/></button></div><div className="mission-progress-row"><span>{progress.done} of {progress.total} steps complete</span><b>{progress.percent}%</b></div><div className="progress-track"><span style={{width:`${progress.percent}%`}}/></div><div className="mission-steps">{mission.steps.map((step, index) => <label className={`mission-step ${step.done?'done':''}`} key={step.id}><input type="checkbox" checked={step.done} onChange={() => onUpdate(mission.id, current => toggleMissionStep(current, step.id))}/><span className="step-number">{index + 1}</span><span>{step.text}</span><small className={`cap cap-${stepStatus(step)}`} title={stepCapability(step).reason}>{stepStatus(step).replaceAll('_', ' ')}</small></label>)}</div>{mission.status !== 'completed' && <div className="mission-actions"><button className="secondary" onClick={() => onUpdate(mission.id, current => setMissionPaused(current, current.status !== 'paused'))}>{mission.status === 'paused' ? <><Play size={14}/> Resume</> : <><Pause size={14}/> Pause</>}</button><span><Clock3 size={13}/> Updated {new Date(mission.updatedAt).toLocaleDateString()}</span></div>}{mission.status === 'completed' && <div className="mission-complete-note"><CircleCheck size={15}/> All steps completed · {mission.completedAt ? new Date(mission.completedAt).toLocaleDateString() : 'Completed'}</div>}<details className="mission-audit"><summary>Activity history · {(mission.events || []).length} events</summary><ol>{[...(mission.events || [])].slice().reverse().slice(0, 12).map(event => <li key={event.id}><span>{event.type.replaceAll('_', ' ')}</span><time>{new Date(event.createdAt).toLocaleString()}</time>{event.details?.stepText && <small>{event.details.stepText}</small>}</li>)}</ol>{(mission.events || []).length > 12 && <small>Showing the 12 most recent events. Full history remains in your local data export.</small>}</details></article>; })}</div>}
    <AgentLab runs={agentRuns || []} onCreate={onAgentCreate} onUpdate={onAgentUpdate} onToolRun={onToolRun} />
    <ToolLab runs={toolRuns || []} onRun={onToolRun} />
    <p className="mission-footnote"><ShieldCheck size={14}/> Local-first task tracking · Local deterministic tools · No cloud sync or external actions</p>
  </section>;
}

function App() {
  const [auth, setAuth] = useState(null); const [usernameRequired, setUsernameRequired] = useState(false); const [logoutNote, setLogoutNote] = useState(''); const [data, setData] = useState(()=>readStore()); const [storageWarning,setStorageWarning]=useState('');
  const [workspace, setWorkspace] = useState('general'); const [view, setView] = useState('chat'); const [activeId, setActiveId] = useState(null); const [input, setInput] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [providers, setProviders] = useState([]); const [mode, setMode] = useState('auto'); const [manualProvider, setManualProvider] = useState(''); const [manualModel, setManualModel] = useState(''); const [showSettings, setShowSettings] = useState(false); const [sidebar, setSidebar] = useState(false); const [dark, setDark] = useState(true); const [files, setFiles] = useState([]);
  const bottomRef = useRef(null); const fileRef = useRef(null);
  const chats = data.chats || [];
  const currentChats = chats.filter(c=>c.workspace===workspace).sort((a,b)=>b.updatedAt-a.updatedAt);
  const active = chats.find(c=>c.id===activeId && c.workspace===workspace) || null;
  const currentWorkspace = WORKSPACES.find(w=>w.id===workspace);
  const messages = active?.messages || [];
  const sendingRef = useRef(false);
  const modelsForProvider = providers.find(p=>p.id===manualProvider)?.models || [];

  const checkAuth=useCallback(()=>{ setAuth(null); fetch('/api/auth-status').then(async r=>{ const d=await r.json().catch(()=>({})); if(r.status===503&&d.code==='session_verification_unavailable'){setAuth('unverified');return;} setUsernameRequired(Boolean(d.usernameRequired)); setAuth(d.authenticated?'yes':'no'); }).catch(()=>setAuth('unverified')); },[]);
  useEffect(()=>{ checkAuth(); },[checkAuth]);
  useEffect(()=>{ if(auth==='yes') loadProviders(); },[auth]);
  useEffect(()=>{ setStorageWarning(saveStore(data)?'':'Device storage is full. Export an Excel backup and remove older chats or attachments before continuing.'); },[data]);
  useEffect(()=>{ bottomRef.current?.scrollIntoView({behavior:'smooth'}); },[messages.length,busy]);
  async function loadProviders(){ try { const r=await fetch('/api/models'); if(r.status===401){setAuth('no');return;} if(r.status===503){setError('Your session could not be verified right now, so providers were not loaded. You are still signed in; try again in a moment.');return;} const d=await r.json(); setProviders(d.providers||[]); if(!manualProvider&&d.providers?.[0]){setManualProvider(d.providers[0].id);setManualModel(d.providers[0].models?.[0]||'');} } catch {} }
  function updateMission(id, fn){setData(old=>({...old,missions:(old.missions||[]).map(m=>m.id===id?fn(m):m)}));}
  function updateChat(id, fn){setData(old=>({...old,chats:(old.chats||[]).map(c=>c.id===id?fn(c):c)}));}
  function newChat(){setView('chat');const c={id:uid(),workspace,title:'New chat',messages:[],createdAt:Date.now(),updatedAt:Date.now()};setData(old=>({...old,chats:[...(old.chats||[]),c]}));setActiveId(c.id);setInput('');setError('');setSidebar(false);}
  function switchWorkspace(id){setView('chat');setWorkspace(id);setActiveId(null);setSidebar(false);setError('');}
  function deleteChat(id){setData(old=>({...old,chats:(old.chats||[]).filter(c=>c.id!==id)}));if(activeId===id)setActiveId(null);}
  async function send(){
    const prompt=input.trim();
    const selectedFiles=[...files];
    if((!prompt&&!selectedFiles.length)||busy||sendingRef.current)return;
    if(mode==='manual'&&(!manualProvider||!manualModel)){setError('Manual mode: choose a provider and model, or switch to Smart auto. Your prompt is kept.');return;}
    sendingRef.current=true;
    setBusy(true);setError('');
    let pendingChatId='';let pendingMessageId='';
    try {
      const loaded=[];
      for(const file of selectedFiles){
        if(loaded.length>=ATTACHMENT_LIMITS.maxFiles)break;
        loaded.push(await readChatAttachment(file,WORKBOOK_READING.enabled?WORKBOOK_PARSER:null));
      }
      const total=attachmentContextTotal(loaded);
      if(total>ATTACHMENT_LIMITS.maxContextChars)throw new Error(`Combined attachment text exceeds ${ATTACHMENT_LIMITS.maxContextChars.toLocaleString()} characters.`);
      const chat=active||{id:uid(),workspace,title:(prompt||loaded[0]?.name||'New chat').slice(0,48),messages:[],createdAt:Date.now(),updatedAt:Date.now()};
      pendingChatId=chat.id;
      if(!active)setActiveId(chat.id);
      const attachmentMeta=loaded.map(({name,type,size,extension,sheets})=>({name,type,size,extension,sheets}));
      const userMessage={id:uid(),role:'user',content:prompt,attachments:attachmentMeta,attachmentContext:loaded.map(({name,text})=>({name,text})),createdAt:Date.now()};
      pendingMessageId=userMessage.id;
      const next=[...(chat.messages||[]),userMessage];
      setData(old=>({...old,chats:active?(old.chats||[]).map(c=>c.id===chat.id?{...c,title:c.messages.length?c.title:(prompt||'Attached files').slice(0,48),messages:next,updatedAt:Date.now()}:c):[...(old.chats||[]),{...chat,messages:next}]}));
      const built=buildChatPayload(next.slice(0,-1),{content:userMessage.content,attachmentPrompt:buildAttachmentPrompt(userMessage.attachmentContext)});
      const apiMessages=built.messages;
      const r=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messages:apiMessages,mode,providerId:manualProvider,model:manualModel})});
      const d=await r.json().catch(()=>({}));
      if(r.status===401&&d.code==='session_required'){setAuth('no');throw new Error('Your session expired. Sign in again; your prompt is kept.');}
      if(r.status===503&&d.code==='session_verification_unavailable')throw new Error('Your session could not be verified right now. Nothing was sent and you are still signed in. Your prompt is kept; press Send to retry.');
      if(!r.ok)throw new Error((d.error||'AI request failed')+(d.retryable?' Press Send to retry.':''));
      const assistant={id:uid(),role:'assistant',content:d.content,provider:d.provider,model:d.model,fallbackCount:d.fallbackCount,catalogueVerified:d.catalogueVerified,routing:d.routing,contextDropped:built.dropped,contextTruncated:built.truncated,createdAt:Date.now()};
      updateChat(chat.id,c=>({...c,messages:[...c.messages,assistant],lastError:'',updatedAt:Date.now()}));
      setInput('');setFiles([]);
    } catch(e) {
      if(pendingChatId&&pendingMessageId)updateChat(pendingChatId,c=>({...c,messages:(c.messages||[]).filter(m=>m.id!==pendingMessageId),lastError:e.message,updatedAt:Date.now()}));
      setError(e.message);setInput(prompt);setFiles(selectedFiles);
    } finally {sendingRef.current=false;setBusy(false);}
  }
  function addFiles(list){const selected=Array.from(list||[]).slice(0,5);setFiles(old=>[...old,...selected].slice(0,5));}
  function exportWorkbook(){const chatRows=chats.map(c=>({ChatID:c.id,Workspace:c.workspace,Title:c.title,CreatedAt:new Date(c.createdAt).toISOString(),UpdatedAt:new Date(c.updatedAt).toISOString()}));const messageRows=chats.flatMap(c=>c.messages.map(m=>({MessageID:m.id,ChatID:c.id,Workspace:c.workspace,Role:m.role,Content:m.content,Provider:m.provider||'',Model:m.model||'',CreatedAt:new Date(m.createdAt).toISOString(),Attachments:(m.attachments||[]).map(a=>a.name).join('; '),AttachmentsJSON:JSON.stringify(m.attachments||[]),AttachmentContext:JSON.stringify(m.attachmentContext||[])})));const workspaceRows=WORKSPACES.map(w=>({WorkspaceID:w.id,Name:w.name}));const missionRows=(data.missions||[]).map(m=>({MissionID:m.id,Title:m.title,Objective:m.objective||'',Workspace:m.workspace||'general',Status:m.status,StepsJSON:JSON.stringify(m.steps||[]),EventsJSON:JSON.stringify(m.events||[]),CreatedAt:new Date(m.createdAt).toISOString(),UpdatedAt:new Date(m.updatedAt).toISOString(),CompletedAt:m.completedAt?new Date(m.completedAt).toISOString():''}));const toolRunRows=(data.toolRuns||[]).map(run=>({RunID:run.id,ToolID:run.toolId,ToolName:run.toolName,Status:run.status,Input:run.input,OutputJSON:run.output?JSON.stringify(run.output):'',Error:run.error||'',CreatedAt:new Date(run.createdAt).toISOString()}));const agentRows=(data.agentRuns||[]).map(run=>({RunID:run.id,Goal:run.goal,Status:run.status,RunJSON:JSON.stringify(run),CreatedAt:new Date(run.createdAt).toISOString(),UpdatedAt:new Date(run.updatedAt).toISOString()}));const settingsRows=[{Key:'exportedAt',Value:new Date().toISOString()},{Key:'schemaVersion',Value:'2.0'}];downloadWorkbook([{name:'Workspaces',rows:workspaceRows},{name:'Chats',rows:chatRows},{name:'Messages',rows:messageRows},{name:'Missions',rows:missionRows},{name:'ToolRuns',rows:toolRunRows},{name:'AgentRuns',rows:agentRows},{name:'AppInfo',rows:settingsRows}],`ALLROUNDER-AI-Workbook-${new Date().toISOString().slice(0,10)}.xlsx`).catch(e=>alert('Could not export workbook: '+e.message));}
  async function importWorkbook(file){try{if(!WORKBOOK_READING.enabled||!WORKBOOK_PARSER)throw new Error(WORKBOOK_READING_BLOCKED_MESSAGE);const {buffer}=await inspectXlsxArchiveFile(file);const wb=WORKBOOK_PARSER.read(buffer,{type:'array',cellFormula:false,cellHTML:false,cellStyles:false,bookVBA:false,WTF:true});validateXlsxWorkbookStructure(wb,WORKBOOK_PARSER);const rows=WORKBOOK_PARSER.utils.sheet_to_json(wb.Sheets.Messages||{});const chatRows=WORKBOOK_PARSER.utils.sheet_to_json(wb.Sheets.Chats||{});const built=chatRows.slice(-200).map((c,chatIndex)=>({id:String(c.ChatID||`imported-chat-${chatIndex}`).slice(0,120),workspace:WORKSPACES.some(w=>w.id===c.Workspace)?c.Workspace:'general',title:String(c.Title||'Imported chat'),createdAt:Date.parse(c.CreatedAt)||Date.now(),updatedAt:Date.parse(c.UpdatedAt)||Date.now(),messages:rows.filter(m=>String(m.ChatID)===String(c.ChatID)).slice(-2000).map((m,messageIndex)=>{let attachments=[],attachmentContext=[];try{attachments=JSON.parse(String(m.AttachmentsJSON||'[]'));}catch{}try{attachmentContext=JSON.parse(String(m.AttachmentContext||'[]'));}catch{}return {id:String(m.MessageID||`imported-message-${c.ChatID}-${messageIndex}`).slice(0,120),role:m.Role==='assistant'?'assistant':'user',content:String(m.Content||'').slice(0,20000),provider:String(m.Provider||'').slice(0,100),model:String(m.Model||'').slice(0,200),attachments:Array.isArray(attachments)?attachments.slice(0,5).map(a=>({name:String(a.name||'').slice(0,160),type:String(a.type||'').slice(0,120),size:Math.max(0,Math.min(Number(a.size)||0,5*1024*1024)),extension:String(a.extension||'').slice(0,12)})):[],attachmentContext:sanitizeAttachmentContext(attachmentContext),createdAt:Date.parse(m.CreatedAt)||Date.now()};})}));const toolRunRows=WORKBOOK_PARSER.utils.sheet_to_json(wb.Sheets.ToolRuns||{});const importedToolRuns=toolRunRows.slice(-20).flatMap((row,index)=>{try{const toolId=String(row.ToolID||'');if(!TOOL_REGISTRY.some(tool=>tool.id===toolId))return [];const rawOutput=String(row.OutputJSON||'');if(rawOutput.length>12000)return [];const parsed=rawOutput?JSON.parse(rawOutput):null;const output=parsed&&typeof parsed==='object'?{summary:typeof parsed.summary==='string'?parsed.summary.slice(0,240):'',text:typeof parsed.text==='string'?parsed.text.slice(0,12000):undefined,data:parsed.data&&typeof parsed.data==='object'?parsed.data:undefined}:null;const status=row.Status==='completed'&&output?'completed':'failed';return [{id:String(row.RunID||`imported-run-${index}`).slice(0,100),toolId,toolName:String(row.ToolName||'Imported tool run').slice(0,80),status,input:String(row.Input||'').slice(0,50000),output,error:String(row.Error||'').slice(0,240),createdAt:Date.parse(row.CreatedAt)||Date.now()}];}catch{return [];}});const agentRows=WORKBOOK_PARSER.utils.sheet_to_json(wb.Sheets.AgentRuns||{});const importedAgentRuns=agentRows.slice(-20).flatMap(row=>{try{const raw=String(row.RunJSON||'');if(!raw||raw.length>70000)return [];const restored=restoreAgentRun(JSON.parse(raw));return restored?[restored]:[];}catch{return [];}});const missionRows=WORKBOOK_PARSER.utils.sheet_to_json(wb.Sheets.Missions||{});const importedMissions=missionRows.flatMap(row=>{try{const steps=JSON.parse(String(row.StepsJSON||'[]'));if(!Array.isArray(steps)||!steps.length||!row.Title)return [];const status=['active','paused','completed'].includes(row.Status)?row.Status:'active';const events=JSON.parse(String(row.EventsJSON||'[]'));return [{id:String(row.MissionID||`imported-mission-${missionRows.indexOf(row)}`).slice(0,120),title:String(row.Title).slice(0,100),objective:String(row.Objective||'').slice(0,1000),workspace:WORKSPACES.some(w=>w.id===row.Workspace)?row.Workspace:'general',status,steps:steps.slice(0,30).map((step,i)=>({id:String(step.id||`imported-${i}`),text:String(step.text||'').slice(0,240),done:Boolean(step.done)})).filter(step=>step.text),events:(Array.isArray(events)?events:[]).slice(-100).filter(e=>e&&typeof e.type==='string').map((e,i)=>({id:String(e.id||`imported-event-${i}`),type:e.type.slice(0,40),details:e.details&&typeof e.details==='object'?Object.fromEntries(Object.entries(e.details).filter(([,v])=>['string','number','boolean'].includes(typeof v)).slice(0,8).map(([k,v])=>[String(k).slice(0,40),typeof v==='string'?v.slice(0,240):v])):{},createdAt:Number(e.createdAt)||Date.now()})),createdAt:Date.parse(row.CreatedAt)||Date.now(),updatedAt:Date.parse(row.UpdatedAt)||Date.now(),completedAt:Date.parse(row.CompletedAt)||null}];}catch{return [];}});setData(old=>({...old,chats:mergeChats(old.chats,built,200),missions:mergeRecordsById(old.missions,importedMissions,500),toolRuns:mergeRecordsById(old.toolRuns,importedToolRuns,200),agentRuns:mergeRecordsById(old.agentRuns,importedAgentRuns,200)}));alert(`Imported ${built.length} chat(s), ${importedMissions.length} mission(s), ${importedToolRuns.length} tool run(s) and ${importedAgentRuns.length} agent plan(s). Existing data was kept.`);}catch(e){alert('Could not import workbook: '+e.message);}}
  async function logout(){let note='';try{const r=await fetch('/api/auth-logout',{method:'POST'});const d=await r.json().catch(()=>({}));if(d.revocationRecorded===false)note='Signed out on this device. The server could not record the sign-out, so a copied session cookie may still work until it expires.';}catch{note='Signed out on this device. The server could not be reached, so the sign-out was not recorded.';}setLogoutNote(note);setAuth('no');}
  if(auth===null)return <div className="loading">Loading your workspace…</div>;
  if(auth==='unverified')return <div className="loading" role="alert"><p>Your session could not be verified right now. You have not been signed out and nothing was changed.</p><button className="primary" style={{minHeight:44}} onClick={checkAuth}>Try again</button></div>;
  if(auth==='no')return <Login notice={logoutNote} usernameRequired={usernameRequired} onLogin={()=>{setLogoutNote('');setAuth('yes');}}/>;
  return <div className={dark?'app dark':'app light'}>
    <aside className={`sidebar ${sidebar?'open':''}`}><div className="side-top"><div className="brand"><div className="brand-mark small"><Sparkles size={17}/></div><span>ALLROUNDER <b>AI</b></span></div><button className="icon-btn mobile-only" onClick={()=>setSidebar(false)}><X size={18}/></button></div>
      <button className="new-chat" onClick={newChat}><Plus size={17}/> New chat <SquarePen size={16}/></button>
      <button className={`workspace mission-nav ${view==='core'?'active':''}`} onClick={()=>{setView('core');setSidebar(false);}}><Bot size={17}/><span>CORE Agents</span></button><button className={`workspace mission-nav ${view==='missions'?'active':''}`} onClick={()=>{setView('missions');setSidebar(false);}}><ClipboardList size={17}/><span>Mission Control</span></button><div className="side-label">WORKSPACES</div><nav className="workspace-list">{WORKSPACES.map(w=><button key={w.id} className={workspace===w.id?'workspace active':'workspace'} onClick={()=>switchWorkspace(w.id)}><w.icon size={17}/><span>{w.name}</span></button>)}</nav>
      <div className="side-label history-label">RECENT CHATS</div><div className="chat-list">{currentChats.map(c=><div className={`chat-item ${activeId===c.id?'selected':''}`} key={c.id}><button onClick={()=>{setView('chat');setActiveId(c.id);setSidebar(false);}}><MessageSquare size={15}/><span>{c.title}</span></button><button className="delete-chat" title="Delete chat" onClick={()=>deleteChat(c.id)}><Trash2 size={14}/></button></div>)}{!currentChats.length&&<p className="empty-side">Your conversations will appear here.</p>}</div>
      <div className="side-bottom"><button className="side-action" onClick={()=>setShowSettings(true)}><Settings size={17}/> Settings & data</button><button className="side-action" onClick={()=>setDark(v=>!v)}>{dark?<Sun size={17}/>:<Moon size={17}/>} {dark?'Light appearance':'Dark appearance'}</button><button className="side-action" onClick={logout}><LogOut size={17}/> Sign out</button><div className="profile"><div className="avatar">A</div><div><b>Personal workspace</b><small>Private instance</small></div><ShieldCheck size={16}/></div></div>
    </aside>
    {sidebar&&<button className="scrim" onClick={()=>setSidebar(false)} aria-label="Close sidebar"/>}
    <main className="main"><header className="topbar"><div className="top-left"><button className="icon-btn mobile-only" onClick={()=>setSidebar(true)}><Menu size={20}/></button><div><div className="crumb">{view==='missions'?'Mission Control':currentWorkspace?.name}</div><div className="subcrumb">{view==='missions'?'Plan and track your work':'Your personal AI workspace'}</div></div></div><div className="top-right"><div className="model-control"><span className="status-dot"/><select value={mode} onChange={e=>setMode(e.target.value)}><option value="auto">Smart auto</option><option value="manual">Manual model</option></select><ChevronDown size={13}/></div><button className="icon-btn" onClick={()=>setShowSettings(true)} title="Settings"><Settings size={18}/></button></div></header>
      {view==='core' ? <CoreWorkspace/> : view==='missions' ? <MissionControl missions={data.missions||[]} workspace={workspace} onCreate={mission=>setData(old=>({...old,missions:[mission,...(old.missions||[])]}))} onUpdate={updateMission} onDelete={id=>setData(old=>({...old,missions:(old.missions||[]).filter(m=>m.id!==id)}))} toolRuns={data.toolRuns||[]} agentRuns={data.agentRuns||[]} onAgentCreate={run=>setData(old=>({...old,agentRuns:[...(old.agentRuns||[]),run].slice(-20)}))} onAgentUpdate={(id,fn)=>setData(old=>({...old,agentRuns:(old.agentRuns||[]).map(run=>run.id===id?fn(run):run)}))} onToolRun={(toolId,toolInput)=>{const run=typeof toolId==='object'?toolId:createToolRun(toolId,toolInput);setData(old=>({...old,toolRuns:appendToolRun(old.toolRuns,run)}));return run;}}/> : <>{messages.length===0?<section className="welcome"><div className="welcome-orb"><Sparkles size={27}/></div><p className="eyebrow">{currentWorkspace?.name.toUpperCase()}</p><h1>What would you like<br/><span>to work on today?</span></h1><p className="welcome-copy">Think, build, learn and create — in one private workspace.</p><div className="suggestions"><button onClick={()=>setInput('Help me plan my next project step by step.') }><GraduationCap size={17}/><span><b>Plan a project</b><small>Break a goal into clear steps</small></span></button><button onClick={()=>setInput('Help me debug this code. I will share the relevant files and error.') }><Code2 size={17}/><span><b>Work on code</b><small>Debug, review and improve</small></span></button><button onClick={()=>setInput('Teach me this topic with a clear explanation and examples.') }><Sparkles size={17}/><span><b>Learn something</b><small>Understand a topic deeply</small></span></button></div></section>:<section className="conversation">{messages.map(m=><article className={`message ${m.role}`} key={m.id}><div className="message-avatar">{m.role==='assistant'?<Sparkles size={16}/>:<span>Y</span>}</div><div className="message-body"><div className="message-name">{m.role==='assistant'?'ALLROUNDER AI':'You'}</div><div className="message-text">{m.content}</div>{m.attachments?.length>0&&<div className="attachment-list">{m.attachments.map(a=><span key={a.name}>📎 {a.name}</span>)}</div>}{m.role==='assistant'&&m.provider&&<div className="response-meta">{m.provider} · {m.model}{m.catalogueVerified===false?' · configured model (catalogue unverified)':''}{m.fallbackCount>0?` · ${m.fallbackCount} fallback(s)`:''}{m.contextDropped>0?` · ${m.contextDropped} older message(s) not sent`:''}{m.contextTruncated>0?` · ${m.contextTruncated} older reply(ies) shortened`:''}</div>}</div></article>)}{busy&&<article className="message assistant"><div className="message-avatar"><Sparkles size={16}/></div><div className="message-body"><div className="message-name">ALLROUNDER AI</div><div className="typing"><i/><i/><i/> <span>Finding the best available model…</span></div></div></article>}<div ref={bottomRef}/></section>}
      <div className="composer-wrap">{storageWarning&&<div className="inline-error" role="alert">{storageWarning}</div>}{error&&<div className="inline-error"><CircleHelp size={15}/><span>{error}</span><button onClick={()=>setError('')}><X size={14}/></button></div>}{mode==='manual'&&<div className="manual-row"><select value={manualProvider} onChange={e=>{setManualProvider(e.target.value);setManualModel(providers.find(p=>p.id===e.target.value)?.models?.[0]||'');}}>{providers.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select><select value={manualModel} onChange={e=>setManualModel(e.target.value)}><option value="">Choose model</option>{modelsForProvider.map(m=><option key={m} value={m}>{m}</option>)}</select><button onClick={loadProviders} className="text-btn"><Activity size={14}/> Refresh</button></div>}
        {files.length>0&&<div className="pending-files">{files.map((f,i)=><span key={i}>📎 {f.name}<button onClick={()=>setFiles(old=>old.filter((_,j)=>i!==j))}><X size={12}/></button></span>)}</div>}
        <div className="composer"><button className="attach" onClick={()=>fileRef.current?.click()} title="Attach files"><Plus size={20}/></button><input ref={fileRef} type="file" multiple hidden onChange={e=>{addFiles(e.target.files);e.target.value='';}}/><textarea value={input} onChange={e=>setInput(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send();}}} placeholder="Message ALLROUNDER AI…" rows={1}/><button className="send" onClick={send} disabled={busy||(!input.trim()&&!files.length)} title="Send"><Send size={18}/></button></div><div className="composer-note">AI can make mistakes. Check important information. · Enter to send, Shift + Enter for a new line</div>
      </div></>}
    </main>
    {showSettings&&<div className="modal-backdrop" onClick={()=>setShowSettings(false)}><section className="settings-modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><div><p className="eyebrow">WORKSPACE CONTROL</p><h2>Settings & data</h2></div><button className="icon-btn" onClick={()=>setShowSettings(false)}><X size={19}/></button></div><div className="setting-block"><h3>AI gateway status</h3><p className="muted">Provider credentials are read only by server functions. They are never sent to the browser.</p>{providers.length?providers.map(p=><div className="provider-row" key={p.id}><span className={`status-dot ${p.catalogReachable?'':'warning'}`}/><div><b>{p.name}</b><small>{describeProvider(p)}</small></div><span className="priority">Priority {p.priority}</span></div>):<p className="warning-box">No gateway configured. Add your provider URLs, model IDs and keys in Vercel Environment Variables. No free-token allowance is created by this app.</p>}<button className="secondary" onClick={loadProviders}><Activity size={15}/> Refresh gateway list</button></div><div className="setting-block"><h3>Excel workbook</h3><p className="muted">Export chats and Mission Control plans into a structured .xlsx workbook, or import a previous workbook. The first version does not silently claim live OneDrive sync.</p><div className="button-row"><button className="secondary" onClick={exportWorkbook}><FileDown size={16}/> Export workbook</button><button className="secondary" onClick={()=>document.getElementById('workbook-import').click()}><FileUp size={16}/> Import workbook</button><input id="workbook-import" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={e=>e.target.files?.[0]&&importWorkbook(e.target.files[0])}/></div><div className="schema"><b>Workbook sheets</b><span>Workspaces · Chats · Messages · Missions · ToolRuns · AgentRuns · AppInfo</span></div></div><div className="setting-block"><h3>Privacy & security</h3><p className="muted">Private password gate with HttpOnly signed session cookie. Keep the deployment protected and never place gateway keys in frontend code, chat messages or a public workbook.</p></div><div className="modal-foot"><button className="secondary" onClick={()=>setShowSettings(false)}>Close</button></div></section></div>}
  </div>;
}

createRoot(document.getElementById('root')).render(<App/>);
