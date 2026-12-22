import React, { useCallback, useEffect, useState } from 'react';

const KINDS = ['preference', 'instruction', 'fact', 'decision'];

export default function KnowledgePanel() {
  const [project, setProject] = useState('allrounder');
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState([]);
  const [topic, setTopic] = useState('');
  const [value, setValue] = useState('');
  const [kind, setKind] = useState('preference');
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const load = useCallback(async (q = query) => {
    try {
      const qs = new URLSearchParams({ project, ...(q.trim() ? { q: q.trim() } : {}) });
      const r = await fetch(`/api/knowledge?${qs}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not load memory.');
      setEntries(d.entries || []);
    } catch (e) { setMsg(e.message); }
  }, [project, query]);

  useEffect(() => { load(''); }, [project]);

  async function save(e) {
    e.preventDefault();
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/knowledge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, topic, value, kind, replace }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.code === 'conflict' ? `Conflict: "${d.existing?.topic}" already exists. Tick "Overwrite existing topic" to update it.` : (d.error || d.code || 'Save failed.'));
      setTopic(''); setValue(''); setReplace(false);
      setMsg(d.corrected ? 'Memory updated (previous value kept in history).' : 'Memory saved and available to CORE.');
      await load();
    } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  async function forget(t) {
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/knowledge', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, topic: t }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || d.code || 'Delete failed.');
      setMsg(`Removed "${t}" from active memory.`);
      await load();
    } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  return (
    <details className="storage-panel">
      <summary>Project Memory ({entries.length} note{entries.length === 1 ? '' : 's'} · {project})</summary>
      <p className="muted">User-approved project notes injected into CORE planning and dual small workers. Secrets and card numbers are automatically refused.</p>
      <div className="ws-form">
        <label>Project scope <input value={project} maxLength={32} onChange={e => setProject(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}/></label>
        <label>Search memory <input value={query} maxLength={200} onChange={e => setQuery(e.target.value)} placeholder="Filter by keyword or prefix…"/></label>
        <div className="mission-actions"><button type="button" disabled={busy} onClick={() => load(query)}>Search / Refresh</button></div>
      </div>
      <form className="ws-form" onSubmit={save}>
        <label>Topic <input required maxLength={80} value={topic} onChange={e => setTopic(e.target.value)} placeholder="e.g. Deployment rules"/></label>
        <label>Kind <select value={kind} onChange={e => setKind(e.target.value)}>{KINDS.map(k => <option key={k} value={k}>{k}</option>)}</select></label>
        <label>Note (max 500 chars) <textarea rows={2} required maxLength={500} value={value} onChange={e => setValue(e.target.value)} placeholder="State the preference, fact, or decision cleanly…"/></label>
        <label className="run-ack"><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)}/> Overwrite existing topic (keeps prior value in history)</label>
        <button disabled={busy || !topic.trim() || !value.trim()}>Save memory</button>
      </form>
      {msg && <p role="status">{msg}</p>}
      {entries.length > 0 && <ul className="run-ledger">{entries.map(e => (
        <li key={e.id}>
          <b>[{e.kind}] {e.topic}:</b> {e.value} <button type="button" disabled={busy} onClick={() => forget(e.topic)}>Forget</button>
        </li>
      ))}</ul>}
    </details>
  );
}
