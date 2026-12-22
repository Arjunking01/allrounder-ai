import React, { useCallback, useEffect, useRef, useState } from 'react';
import ConfirmDialog from './ConfirmDialog.jsx';
import { journalView, previewLines, outcomeView, recoveryErrorView } from './lib/mission-client.js';
// Interrupted-import recovery (Phase 4.2f). Shows the REAL journal state, previews what recovery/rollback would do, and asks for explicit confirmation before rollback.
// Recovery is write-ahead journal + read-based reconciliation: never presented as atomic. Results say whether the stored journal actually shows them.
export default function ImportRecovery({ api }) {
  const [list, setList] = useState(null); const [loadErr, setLoadErr] = useState(''); const [showAll, setShowAll] = useState(false); const [sel, setSel] = useState(null);
  const [outcome, setOutcome] = useState(null); const [busy, setBusy] = useState(false); const [confirming, setConfirming] = useState(false); const lock = useRef(false); const prevRef = useRef(null);
  const load = useCallback(async () => { try { setLoadErr(''); setList(await api.storageJournals()); } catch (e) { setLoadErr(recoveryErrorView(e).text); } }, [api]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (sel) prevRef.current?.focus(); }, [sel]);
  const outRef = useRef(null); useEffect(() => { if (outcome) outRef.current?.focus(); }, [outcome]); // after a dialog/preview closes, focus lands on the result instead of being lost to <body>
  const guarded = async fn => { if (lock.current) return; lock.current = true; setBusy(true); try { await fn(); } finally { lock.current = false; setBusy(false); } }; // one action at a time: duplicate clicks do nothing
  const preview = id => guarded(async () => { setOutcome(null); setConfirming(false); try { setSel({ id, preview: (await api.storageAct({ action: 'storage_import_recover_preview', journalId: id })).preview }); } catch (e) { setSel(null); setOutcome(recoveryErrorView(e)); } });
  const finish = async (kind, fn) => { try { const r = await fn(); setOutcome(outcomeView(kind, r.result)); } catch (e) { setOutcome(recoveryErrorView(e)); } setSel(null); setConfirming(false); await load(); };
  const reconcile = () => guarded(() => finish('recover', () => api.storageAct({ action: 'storage_import_recover', journalId: sel.id })));
  const rollback = () => guarded(() => finish('rollback', () => api.storageAct({ action: 'storage_import_rollback', journalId: sel.id, confirm: true })));
  const all = list?.journals || []; const shown = (showAll ? all : all.filter(j => j.interrupted || j.needsAttention)).map(journalView);
  const v = sel ? journalView(all.find(j => j.journalId === sel.id)) : null;
  return (<section className="recovery" aria-labelledby="rec-h">
    <h3 id="rec-h">Interrupted imports</h3>
    <p className="muted">Recovery reads your stored records and the import journal. It is not an atomic rollback: records are restored one at a time, and anything changed since the import is left alone.</p>
    <div className="mission-actions"><button className="touch" disabled={busy} onClick={() => guarded(load)}>Refresh</button><label className="touch"><input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} /> Show all imports</label></div>
    {loadErr && loadErr !== outcome?.text && <p role="alert" className="storage-bad">{loadErr}</p>}
    {outcome && <p ref={outRef} tabIndex={-1} role={outcome.tone === 'bad' ? 'alert' : 'status'} className={`storage-${outcome.tone}`}>{outcome.text}</p>}
    {list && !shown.length && !loadErr && <p role="status">{all.length ? 'No interrupted imports. Tick “Show all imports” to see completed ones.' : 'No imports have been recorded.'}</p>}
    <ul className="rec-list">{shown.map(j => (<li key={j.id} className={`rec-item storage-${j.tone}`}>
      <strong>{j.title}</strong> <span className="muted">· {j.when} · id {j.short}</span>
      <div>{j.text}</div><div className="muted">{j.facts.join(' · ')}</div>
      <div className="mission-actions"><button className="touch" disabled={busy || (!j.canRecover && !j.canRollback)} aria-label={`Review recovery options for import ${j.short}`} onClick={() => preview(j.id)}>Review recovery</button></div>
    </li>))}</ul>
    {sel && <div className="rec-preview" role="region" aria-labelledby="rec-pv" tabIndex={-1} ref={prevRef}>
      <h4 id="rec-pv">Recovery preview — import {v?.short}</h4>
      {v && <p>{v.title}. {v.text}</p>}
      {sel.preview.recover.applies && <div><strong>Reconcile journal</strong><ul>{previewLines('recover', sel.preview).map((l, i) => <li key={i}>{l}</li>)}</ul><button className="touch" disabled={busy} onClick={reconcile}>Reconcile journal (does not change data)</button></div>}
      {sel.preview.rollback.available && <div><strong>Roll back import</strong><ul>{previewLines('rollback', sel.preview).map((l, i) => <li key={i}>{l}</li>)}</ul><button className="touch dlg-danger" disabled={busy} onClick={() => setConfirming(true)}>Roll back import…</button></div>}
      {!sel.preview.recover.applies && !sel.preview.rollback.available && <p role="status">Nothing can be recovered for this import right now.</p>}
      <button className="touch" disabled={busy} onClick={() => setSel(null)}>Close preview</button>
    </div>}
    <ConfirmDialog open={confirming && !!sel} danger title="Roll back this import?" body={sel ? previewLines('rollback', sel.preview).join(' ') : ''} confirmLabel="Roll back" cancelLabel="Keep the data as it is" onConfirm={rollback} onCancel={() => setConfirming(false)} />
  </section>);
}
