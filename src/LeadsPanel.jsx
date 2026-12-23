import React, { useCallback, useEffect, useState } from 'react';

const PROBLEM_FIRST_TEMPLATE = 'Hi {{business_name}}, I noticed customers may struggle to find you online. I build mobile-friendly websites—here are two examples: https://tb-jewellery-official.vercel.app/ and https://srisvlnwallpapermanufacturer.vercel.app/. Would a quick preview help?';

export default function LeadsPanel({ api }) {
  const [leads, setLeads] = useState([]);
  const [grants, setGrants] = useState([]);
  const [businessName, setBusinessName] = useState('');
  const [channel, setChannel] = useState('whatsapp');
  const [contact, setContact] = useState('');
  const [city, setCity] = useState('');
  const [notes, setNotes] = useState('');
  // Level-2 Grant creation
  const [grantChannel, setGrantChannel] = useState('whatsapp');
  const [grantCategory, setGrantCategory] = useState('local businesses');
  const [grantTemplate, setGrantTemplate] = useState(PROBLEM_FIRST_TEMPLATE);
  const [grantCap, setGrantCap] = useState(5);
  const [grantConfirm, setGrantConfirm] = useState(false);
  // Active grant & reply state
  const [selectedGrantId, setSelectedGrantId] = useState('');
  const [replyLeadId, setReplyLeadId] = useState('');
  const [replyText, setReplyText] = useState('');
  const [replyConfirm, setReplyConfirm] = useState(false);
  const [replyContext, setReplyContext] = useState('');
  const [replyAnalysis, setReplyAnalysis] = useState(null);
  const [researchUrl, setResearchUrl] = useState('');
  const [researchResult, setResearchResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => {
    try {
      const [ld, gd] = await Promise.all([api.act({ action: 'leads_list' }), api.act({ action: 'grant_list' })]);
      setLeads(ld.leads || []);
      const gs = (gd.grants || []).filter(g => !g.revokedAt && g.expiresAt > Date.now());
      setGrants(gs);
      if (!selectedGrantId && gs[0]) setSelectedGrantId(gs[0].id);
    } catch (e) { setMsg(e.message || 'Could not load leads/grants.'); }
  }, [api, selectedGrantId]);

  useEffect(() => { load(); }, [load]);

  async function addLead(e) {
    e.preventDefault();
    setBusy(true); setMsg('');
    try {
      const d = await api.act({ action: 'leads_ingest', source: 'grok_daily', leads: [{ businessName, channel, contact, city, notes, niche: 'website_creation', score: 80 }] });
      setMsg(d.added?.length ? `Saved lead "${businessName}" to Turso.` : 'Duplicate lead skipped.');
      setBusinessName(''); setContact(''); setCity(''); setNotes('');
      await load();
    } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  async function createGrant(e) {
    e.preventDefault();
    setBusy(true); setMsg('');
    try {
      const d = await api.act({ action: 'grant_create', channel: grantChannel, recipientCategory: grantCategory, template: grantTemplate, maxPerDay: Number(grantCap) || 5, ttlHours: 72, confirm: grantConfirm });
      setGrantConfirm(false);
      setSelectedGrantId(d.grant.id);
      setMsg(`Created Level-2 grant (${d.grant.channel}, max ${d.grant.maxPerDay}/day).`);
      await load();
    } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  async function prepareHandoff(lead) {
    const g = grants.find(x => x.id === selectedGrantId) || grants.find(x => x.channel === lead.channel);
    if (!g) { setMsg(`Create an active Level-2 grant for ${lead.channel} first.`); return; }
    const vars = { business_name: lead.businessName, first_name: lead.businessName.split(' ')[0] || 'there', city: lead.city || 'your city' };
    const message = g.template.replace(/\{\{([a-z_]+)\}\}/g, (_, k) => vars[k] || '');
    setBusy(true); setMsg('');
    try {
      const d = await api.act({ action: 'leads_prepare_contact', leadId: lead.id, grantId: g.id, recipientCategory: g.recipientCategory, vars, message });
      if (!d.allowed) setMsg(`Blocked by PolicyStore: ${d.decision?.reason || 'grant check failed'}`);
      else setMsg(d.note || 'Assisted handoff queued to your tablet.');
      await load();
    } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  async function confirmSent(leadId) {
    setBusy(true); setMsg('');
    try { await api.act({ action: 'leads_confirm_sent', leadId, confirm: true }); setMsg('Marked sent_confirmed.'); await load(); } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  async function submitReply(e) {
    e.preventDefault();
    setBusy(true); setMsg('');
    try {
      await api.act({ action: 'leads_approve_reply', leadId: replyLeadId, replyText, confirm: replyConfirm });
      setReplyLeadId(''); setReplyText(''); setReplyConfirm(false);
      setMsg('Level-3 client reply approved and queued to tablet handoff.');
      await load();
    } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  async function analyzeReply(e) {
    e.preventDefault();
    setBusy(true); setMsg(''); setReplyAnalysis(null);
    try {
      const d = await api.act({ action: 'leads_analyze_reply', text: replyContext });
      setReplyAnalysis(d.analysis);
    } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  async function researchSite(e) {
    e.preventDefault();
    setBusy(true); setMsg(''); setResearchResult(null);
    try {
      const d = await api.act({ action: 'web_research', url: researchUrl });
      setResearchResult(d.research);
    } catch (err) { setMsg(`Error: ${err.message}`); } finally { setBusy(false); }
  }

  async function copyDraft(text) {
    try {
      await navigator.clipboard.writeText(text);
      setMsg('Copied to clipboard. Review it before sharing; nothing was sent.');
    } catch { setMsg('Clipboard access is unavailable; select and copy the draft manually.'); }
  }

  return (
    <details className="storage-panel">
      <summary>Daily Leads &amp; Outreach ({leads.length} lead{leads.length === 1 ? '' : 's'} · {grants.length} active grant{grants.length === 1 ? '' : 's'})</summary>
      <p className="muted">Deduplicated lead queue stored in Turso. First contact requires an active Level-2 PolicyStore grant; client replies require explicit Level-3 confirmation.</p>

      <form className="ws-form" onSubmit={addLead}>
        <label>Business / Client name <input required maxLength={100} value={businessName} onChange={e => setBusinessName(e.target.value)} placeholder="e.g. Sri Sai Dental Clinic"/></label>
        <label>Channel <select value={channel} onChange={e => setChannel(e.target.value)}><option value="whatsapp">WhatsApp</option><option value="instagram_dm">Instagram DM</option><option value="email">Email</option></select></label>
        <label>Contact (phone with country code, @handle, or email) <input required maxLength={120} value={contact} onChange={e => setContact(e.target.value)} placeholder="+919876543210 or @handle"/></label>
        <label>City (optional) <input maxLength={60} value={city} onChange={e => setCity(e.target.value)} placeholder="Vijayawada"/></label>
        <label>Grok research notes (optional) <textarea rows={2} maxLength={400} value={notes} onChange={e => setNotes(e.target.value)} placeholder="No website found; strong reviews"/></label>
        <div className="mission-actions"><button disabled={busy || !businessName.trim() || !contact.trim()}>Save lead</button><button type="button" disabled={busy} onClick={load}>Refresh</button></div>
      </form>

      <details className="storage-panel">
        <summary>Level-2 Outreach Grant ({grants.length} active)</summary>
        <form className="ws-form" onSubmit={createGrant}>
          <label>Grant channel <select value={grantChannel} onChange={e => setGrantChannel(e.target.value)}><option value="whatsapp">WhatsApp</option><option value="instagram_dm">Instagram DM</option><option value="email">Email</option></select></label>
          <label>Recipient category <input required maxLength={60} value={grantCategory} onChange={e => setGrantCategory(e.target.value)}/></label>
          <label>Approved template (placeholders: {'{{business_name}}'}, {'{{first_name}}'}, {'{{city}}'}; only the two verified portfolio links are allowed) <textarea rows={3} required maxLength={1200} value={grantTemplate} onChange={e => setGrantTemplate(e.target.value)}/></label>
          <button type="button" disabled={busy} onClick={() => setGrantTemplate(PROBLEM_FIRST_TEMPLATE)}>Use problem-first preset</button>
          <label>Daily cap (1–20) <input type="number" min={1} max={20} value={grantCap} onChange={e => setGrantCap(e.target.value)}/></label>
          <label className="run-ack"><input type="checkbox" checked={grantConfirm} onChange={e => setGrantConfirm(e.target.checked)}/> I explicitly approve creating this Level-2 bounded outreach grant.</label>
          <button disabled={busy || !grantConfirm}>Create Level-2 grant</button>
        </form>
      </details>

      {msg && <p role="status">{msg}</p>}

      {leads.length > 0 && <ul className="run-ledger">{leads.slice(0, 15).map(l => (
        <li key={l.id}>
          <b>{l.businessName}</b> ({l.channel}: {l.contact}{l.city ? ` · ${l.city}` : ''}) · <span>{l.status}</span>
          <div className="mission-actions">
            {l.status === 'new' && <button type="button" disabled={busy} onClick={() => prepareHandoff(l)}>{l.channel === 'whatsapp' ? 'Copy & Open WhatsApp' : `Prepare ${l.channel} handoff`}</button>}
            {l.status === 'handoff_queued' && <button type="button" disabled={busy} onClick={() => confirmSent(l.id)}>Confirm sent</button>}
            <button type="button" disabled={busy} onClick={() => { setReplyLeadId(l.id); setReplyConfirm(false); }}>Approve L3 reply</button>
          </div>
        </li>
      ))}</ul>}

      {replyLeadId && <form className="ws-form ws-confirm" onSubmit={submitReply}>
        <label>Level-3 Client Reply ({replyLeadId}) <textarea rows={2} required maxLength={1500} value={replyText} onChange={e => setReplyText(e.target.value)} placeholder="Write your approved reply…"/></label>
        <label className="run-ack"><input type="checkbox" checked={replyConfirm} onChange={e => setReplyConfirm(e.target.checked)}/> I explicitly approve sending this client reply via tablet handoff (Level 3).</label>
        <div className="mission-actions"><button disabled={busy || !replyConfirm || !replyText.trim()}>Queue L3 reply handoff</button><button type="button" onClick={() => setReplyLeadId('')}>Cancel</button></div>
      </form>}

      <details className="storage-panel">
        <summary>Client replied — draft a follow-up &amp; demo</summary>
        <p className="muted">Paste the outbound message and client reply together. Analysis is deterministic; it does not send a message or deploy a site.</p>
        <form className="ws-form" onSubmit={analyzeReply}>
          <label>Outbound message + client reply <textarea rows={5} required maxLength={6000} value={replyContext} onChange={e => setReplyContext(e.target.value)} placeholder={'Outbound: ...\nClient: ...\nShop: ...\nCity/area: ...\nPhone (optional): ...'}/></label>
          <button disabled={busy || !replyContext.trim()}>Analyze &amp; draft</button>
        </form>
        {replyAnalysis && <>
          <p><b>Extracted:</b> {replyAnalysis.extracted.shopName || 'Shop not identified'} · {replyAnalysis.extracted.cityOrArea || 'Area not identified'} · {replyAnalysis.extracted.category} · {replyAnalysis.extracted.phone || 'Phone not found'} · intent: {replyAnalysis.extracted.intent}</p>
          <label>WhatsApp follow-up draft <textarea rows={3} readOnly value={replyAnalysis.followUpReply}/></label>
          <button type="button" onClick={() => copyDraft(replyAnalysis.followUpReply)}>Copy follow-up</button>
          <label>Copy-ready demo builder prompt <textarea rows={5} readOnly value={replyAnalysis.demoBuilderPrompt}/></label>
          <button type="button" onClick={() => copyDraft(replyAnalysis.demoBuilderPrompt)}>Copy demo prompt</button>
          <p className="muted">{replyAnalysis.note}</p>
        </>}
      </details>

      <details className="storage-panel">
        <summary>Read-only public website research</summary>
        <p className="muted">Fetches public text only, with private-network blocking, a 10-second timeout, redirect revalidation, and a 16 KB text limit.</p>
        <form className="ws-form" onSubmit={researchSite}>
          <label>Public website URL <input type="url" required maxLength={2048} value={researchUrl} onChange={e => setResearchUrl(e.target.value)} placeholder="https://example.com"/></label>
          <button disabled={busy || !researchUrl.trim()}>Research site</button>
        </form>
        {researchResult && <><p><b>Fetched:</b> {researchResult.url} · HTTP {researchResult.status}</p><pre className="run-ledger">{researchResult.text}</pre></>}
      </details>
    </details>
  );
}
