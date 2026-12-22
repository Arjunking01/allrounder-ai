import React, { useCallback, useEffect, useState } from 'react';

export default function SkillsPanel({ api }) {
  const [skills, setSkills] = useState([]);
  const [selected, setSelected] = useState(null);
  const [why, setWhy] = useState('');
  const [body, setBody] = useState('');
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => {
    try { const d = await api.act({ action: 'skills_list' }); setSkills(d.skills || []); } catch (e) { setMsg(e.message || 'Could not load skills.'); }
  }, [api]);

  useEffect(() => { load(); }, [load]);

  async function inspectSkill(skillId) {
    setBusy(true); setMsg('');
    try {
      const d = await api.act({ action: 'skills_read', skillId });
      setSelected(d.skill);
      setBody(d.skill?.body || '');
      setWhy('');
      setConfirmApprove(false);
    } catch (e) { setMsg(`Error: ${e.message}`); } finally { setBusy(false); }
  }

  async function proposeUpdate(e) {
    e.preventDefault();
    if (!selected) return;
    setBusy(true); setMsg('');
    try {
      await api.act({ action: 'skills_propose', skillId: selected.id, body, why: why || 'Workflow improvement' });
      setMsg(`Proposed update for "${selected.title}". Approve below (Level 3) to activate.`);
      await inspectSkill(selected.id);
      await load();
    } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  async function decideProposal(proposalId, reject = false) {
    setBusy(true); setMsg('');
    try {
      await api.act({ action: 'skills_approve', skillId: selected.id, proposalId, confirm: reject ? true : confirmApprove, reject });
      setConfirmApprove(false);
      setMsg(reject ? 'Proposal rejected.' : 'Skill updated and activated (Level 3 approved).');
      await inspectSkill(selected.id);
      await load();
    } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  return (
    <details className="storage-panel">
      <summary>CORE Skills &amp; Policies ({skills.length} loaded)</summary>
      <p className="muted">Portable SKILL.md rules consulted by CORE before planning and execution. Core security policies are locked; workflow skills can be proposed and approved (Level 3) with version history.</p>
      <div className="mission-actions"><button type="button" disabled={busy} onClick={load}>Refresh skills</button></div>
      {msg && <p role="status">{msg}</p>}
      {skills.length > 0 && <ul className="run-ledger">{skills.map(s => (
        <li key={s.id}>
          <b>{s.title}</b> ({s.kind} · v{s.version || 1}{s.pendingProposals ? ` · ${s.pendingProposals} pending` : ''})
          {' '}<button type="button" disabled={busy} onClick={() => inspectSkill(s.id)}>Inspect / Improve</button>
        </li>
      ))}</ul>}
      {selected && <div className="ws-form ws-confirm">
        <b>{selected.title}</b> (<code>{selected.id}</code> · {selected.kind})
        {selected.kind === 'core_policy' ? <p className="muted">Locked core safety/permission policy (cannot be modified by proposals).</p> : (
          <form className="ws-form" onSubmit={proposeUpdate}>
            <label>Skill instructions <textarea rows={4} required value={body} onChange={e => setBody(e.target.value)}/></label>
            <label>Reason for improvement <input required maxLength={200} value={why} onChange={e => setWhy(e.target.value)} placeholder="e.g. Add clearer mobile QA checklist"/></label>
            <button disabled={busy || !body.trim() || !why.trim()}>Propose skill update</button>
          </form>
        )}
        {(selected.proposals || []).filter(p => p.status === 'pending').map(p => (
          <div key={p.id} className="ws-form">
            <p><b>Pending proposal {p.id}:</b> {p.why}</p>
            <label className="run-ack"><input type="checkbox" checked={confirmApprove} onChange={e => setConfirmApprove(e.target.checked)}/> I reviewed this skill update and approve activating it (Level 3).</label>
            <div className="mission-actions">
              <button type="button" disabled={busy || !confirmApprove} onClick={() => decideProposal(p.id, false)}>Approve &amp; Activate</button>
              <button type="button" disabled={busy} onClick={() => decideProposal(p.id, true)}>Reject</button>
            </div>
          </div>
        ))}
      </div>}
    </details>
  );
}
