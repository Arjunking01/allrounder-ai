import React, { useCallback, useEffect, useState } from 'react';
import MissionWorkspace from './MissionWorkspace.jsx';
import NotificationsPanel from './NotificationsPanel.jsx';
import StoragePanel from './StoragePanel.jsx';
import DeviceBridgePanel from './DeviceBridgePanel.jsx';
import KnowledgePanel from './KnowledgePanel.jsx';
import LeadsPanel from './LeadsPanel.jsx';
import SkillsPanel from './SkillsPanel.jsx';
import { missionApi, missionButtons, missionSummary, storageBanner } from './lib/mission-client.js';
// Thin shell: all logic lives in lib/mission-client.js (unit-tested). Shows BACKEND missions (server-persisted, linked to CORE tasks).
export default function BackendMissions({ localMissions = [] }) {
  const api = React.useMemo(() => missionApi(), []);
  const [missions, setMissions] = useState([]); const [storage, setStorage] = useState(null); const [msg, setMsg] = useState(''); const [busy, setBusy] = useState(false); const [form, setForm] = useState(null); const [confirming, setConfirming] = useState(null); const [open, setOpen] = useState(null);
  const load = useCallback(async () => { try { const d = await api.list(); setMissions(d.missions || []); setStorage(d.storage); setMsg(''); } catch (e) { setMsg(e.status === 401 ? 'Sign in to see server missions.' : e.message); } }, [api]);
  useEffect(() => { load(); }, [load]);
  const act = async (body) => { setBusy(true); try { await api.act(body); await load(); } catch (e) { setMsg(`${e.message}${e.code ? ` (${e.code})` : ''}`); } finally { setBusy(false); } };
  const submitCreate = async e => { e.preventDefault(); if (!form?.title?.trim()) return; await act({ action: 'create', mission: { title: form.title.trim(), objective: (form.objective || '').trim() } }); setForm(null); };
  const importLocal = async () => { setBusy(true); try { const r = await api.importLocal(localMissions); setMsg(`Imported ${r.results.filter(x => x.mission).length} of ${r.results.length}. Local missions were not changed.`); await load(); } catch (e) { setMsg(e.message); } finally { setBusy(false); } };
  const exportAll = async () => { try { const d = await api.exportAll(); const url = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = 'allrounder-missions.json'; a.click(); URL.revokeObjectURL(url); } catch (e) { setMsg(e.message); } };
  return (
    <section className="backend-missions">
      <h3>Server missions (linked to CORE tasks)</h3>
      <NotificationsPanel api={api}/>
      <StoragePanel/>
      <DeviceBridgePanel api={api}/>
      <KnowledgePanel/>
      <LeadsPanel api={api}/>
      <SkillsPanel api={api}/>
      <p className="muted">{storageBanner(storage)}</p>
      <div className="mission-actions">
        <button disabled={busy} onClick={() => setForm({ title: '', objective: '' })}>New server mission</button>
        <button disabled={busy || !localMissions.length} onClick={importLocal}>Copy local missions to server</button>
        <button disabled={busy} onClick={() => act({ action: 'recover' })}>Recover interrupted</button>
        <button onClick={exportAll}>Export JSON</button>
      </div>
      {form && <form className="ws-form" onSubmit={submitCreate} aria-label="New mission"><label>Mission title <input required maxLength={120} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })}/></label><label>Objective (optional) <textarea rows={2} maxLength={1000} value={form.objective} onChange={e => setForm({ ...form, objective: e.target.value })}/></label><button disabled={busy || !form.title.trim()}>Create mission</button> <button type="button" onClick={() => setForm(null)}>Cancel</button></form>}
      {msg && <p role="status">{msg}</p>}
      {missions.map(m => { const s = missionSummary(m); return (
        <article key={m.id} className="mission-card">
          <b>{m.title}</b> <span className={`cap cap-${m.state}`}>{s.state}</span>
          <div className="muted">{s.tasks} CORE task(s) · retries {s.retries} · {s.evidence}</div>
          {s.waitingNote && <div role="status" className="muted">{s.waitingNote}</div>}
          {s.error && <div role="alert">{s.error}</div>}
          <div className="mission-actions">{missionButtons(m).map(b => <button key={b.to} disabled={busy} onClick={() => b.needsEvidence ? setConfirming({ id: m.id, linked: m.linkedTasks.length }) : act(b.action === 'resume_external' ? { action: 'resume_external', id: m.id } : { action: 'transition', id: m.id, to: b.to })}>{b.label}</button>)}<button aria-expanded={open === m.id} onClick={() => setOpen(open === m.id ? null : m.id)}>{open === m.id ? 'Hide workspace' : 'Open workspace'}</button></div>
          {confirming?.id === m.id && <div role="alertdialog" aria-label="Confirm completion" className="ws-confirm"><p>{confirming.linked ? 'Complete only if you accept that unverified or untested results are recorded as NOT independently verified.' : 'No CORE task is linked. Complete by your own statement (recorded as NOT verified)?'}</p><button onClick={async () => { const c = confirming; setConfirming(null); await act({ action: 'transition', id: c.id, to: 'completed', attestation: c.linked ? undefined : true, acknowledgeUnverified: c.linked ? true : undefined }); }}>Confirm completion</button> <button onClick={() => setConfirming(null)}>Keep working</button></div>}
          {open === m.id && <MissionWorkspace api={api} mission={m} onChanged={load}/>}
        </article>); })}
    </section>
  );
}
