// Phase 4.2v — Daily Lead-Gen & Permission-Gated Outreach Pipeline (Grok / FreeLLMAPI -> Turso -> PolicyStore -> Safe WhatsApp/Instagram handoff).
// Never auto-sends messages without an active Level-2 grant (first contact) or explicit Level-3 user confirmation (client replies).
import { createHash } from 'node:crypto';
import { hasSecretContent } from './project-inventory.js';
import { enforce } from './policy.js';

const err = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const sha = s => createHash('sha256').update(String(s)).digest('hex');
const CHANNELS = new Set(['whatsapp', 'instagram_dm', 'email']);

function cleanLead(raw, source) {
  if (!raw || typeof raw !== 'object') throw err('invalid_lead', 'Lead must be an object.');
  const businessName = String(raw.businessName || raw.name || '').trim().slice(0, 100);
  const channel = String(raw.channel || 'whatsapp').trim().toLowerCase();
  const contact = String(raw.contact || '').trim().slice(0, 120);
  const city = String(raw.city || '').trim().slice(0, 60);
  const niche = String(raw.niche || 'website_creation').trim().slice(0, 60);
  const notes = String(raw.notes || '').trim().slice(0, 400);
  const sourceUrl = String(raw.sourceUrl || '').trim().slice(0, 300);
  const score = Math.max(0, Math.min(100, Math.round(Number(raw.score) || 50)));
  if (!businessName || businessName.length < 2) throw err('invalid_lead', 'businessName is required.');
  if (!CHANNELS.has(channel)) throw err('invalid_channel', 'channel must be whatsapp, instagram_dm, or email.');
  if (!contact || contact.length < 3) throw err('invalid_lead', 'contact handle, phone, or email is required.');
  if (hasSecretContent(`${businessName} ${contact} ${notes}`)) throw err('secret_refused', 'Secret-like content refused in lead.', 422);
  const dedupKey = sha(`${channel}:${contact.toLowerCase().replace(/\s+/g, '')}`).slice(0, 16);
  return { id: `lead-${dedupKey}`, businessName, channel, contact, city, niche, notes, sourceUrl, score, source: String(source || 'grok_daily').slice(0, 40) };
}

export function buildAssistedHandoff(lead, message) {
  if (lead.channel === 'whatsapp') {
    const digits = lead.contact.replace(/[^0-9]/g, '');
    if (digits.length < 8) throw err('invalid_contact', 'WhatsApp contact must include a valid phone number with country code.');
    return { kind: 'whatsapp_url', url: `https://wa.me/${digits}?text=${encodeURIComponent(message)}`, clipboardText: message };
  }
  if (lead.channel === 'instagram_dm') {
    const handle = lead.contact.replace(/^@+/, '').replace(/[^a-zA-Z0-9._]/g, '');
    return { kind: 'instagram_handoff', url: handle ? `https://www.instagram.com/${handle}/` : 'https://www.instagram.com/direct/inbox/', clipboardText: message };
  }
  return { kind: 'email_draft', url: null, clipboardText: message };
}

export class LeadPipelineStore {
  constructor(adapter, { now = () => Date.now() } = {}) { this.a = adapter; this.now = now; }
  #k(owner, id) { return `lead:${owner}:${id}`; }

  async ingest(owner, rawLeads, { source = 'grok_daily' } = {}) {
    if (!Array.isArray(rawLeads) || !rawLeads.length) throw err('invalid_leads', 'Provide a non-empty array of leads.');
    const added = [], skipped = [];
    const at = this.now();
    for (const raw of rawLeads.slice(0, 50)) {
      const c = cleanLead(raw, source);
      const rec = { ...c, owner, status: 'new', createdAt: at, updatedAt: at, history: [{ at, event: 'ingested', source: c.source }] };
      const r = await this.a.putIfAbsent(this.#k(owner, c.id), rec);
      if (r.ok) added.push(rec); else skipped.push(c.id);
    }
    return { added, skipped, totalProcessed: added.length + skipped.length };
  }

  async list(owner, { status = null, channel = null } = {}) {
    let rows = (await this.a.list(`lead:${owner}:`, 200)).map(r => r.value);
    if (status) rows = rows.filter(x => x.status === status);
    if (channel) rows = rows.filter(x => x.channel === channel);
    return rows.sort((a, b) => (b.score - a.score) || (b.updatedAt - a.updatedAt));
  }

  /** Policy-gated Level-2 first-contact preparation + safe assisted Termux handoff. Never auto-sends. */
  async prepareFirstContact(owner, leadId, { policyStore, bridgeStore = null, grantId, recipientCategory, vars = {}, message, actor = { kind: 'user' } }) {
    const cur = await this.a.get(this.#k(owner, String(leadId || '')));
    if (!cur) throw err('not_found', 'Lead not found.', 404);
    const lead = cur.value;
    const decision = await policyStore.decideFirstContact(owner, {
      grantId, channel: lead.channel, recipientCategory, recipientId: lead.contact, vars, message, now: this.now()
    });
    if (!decision.allowed) return { allowed: false, decision, lead };

    const handoff = buildAssistedHandoff(lead, message);
    const bridgeJobs = [];
    if (bridgeStore) {
      bridgeJobs.push(await bridgeStore.enqueue(owner, actor, { action: 'termux.clipboard_set', args: { text: handoff.clipboardText } }));
      if (handoff.url) bridgeJobs.push(await bridgeStore.enqueue(owner, actor, { action: 'termux.open_url', args: { url: handoff.url } }));
    }
    const at = this.now();
    const next = { ...lead, status: 'handoff_queued', updatedAt: at, lastGrantId: decision.grantId, lastHandoff: handoff, history: [...(lead.history || []), { at, event: 'first_contact_handoff_queued', grantId: decision.grantId }].slice(-20) };
    const w = await this.a.compareAndSet(this.#k(owner, lead.id), cur.version, next);
    if (!w.ok) throw err('conflict', 'Concurrent lead update.', 409);
    return { allowed: true, decision, handoff, bridgeJobs, lead: next, sent: false, note: 'Assisted handoff queued. Tap Send on your tablet, then confirm sent.' };
  }

  async confirmSent(owner, leadId, actor, { confirm = false } = {}) {
    if (actor?.kind !== 'user' || confirm !== true) throw err('permission_denied', 'Only the signed-in user can confirm a message was sent.', 403);
    const cur = await this.a.get(this.#k(owner, String(leadId || '')));
    if (!cur) throw err('not_found', 'Lead not found.', 404);
    const at = this.now();
    const next = { ...cur.value, status: 'sent_confirmed', updatedAt: at, history: [...(cur.value.history || []), { at, event: 'sent_confirmed' }].slice(-20) };
    const w = await this.a.compareAndSet(this.#k(owner, cur.value.id), cur.version, next);
    if (!w.ok) throw err('conflict', 'Concurrent lead update.', 409);
    return next;
  }

  /** Client replies strictly require Level-3 explicit user approval every time. */
  async approveReply(owner, leadId, actor, { replyText, confirm = false, bridgeStore = null } = {}) {
    enforce({ action: 'client_reply_send', actor, confirm });
    const text = String(replyText || '').trim();
    if (!text || text.length > 1500) throw err('invalid_reply', 'Reply must be 1–1500 characters.');
    if (hasSecretContent(text)) throw err('secret_refused', 'Secret-like content refused in client reply.', 422);
    const cur = await this.a.get(this.#k(owner, String(leadId || '')));
    if (!cur) throw err('not_found', 'Lead not found.', 404);
    const handoff = buildAssistedHandoff(cur.value, text);
    const bridgeJobs = [];
    if (bridgeStore) {
      bridgeJobs.push(await bridgeStore.enqueue(owner, actor, { action: 'termux.clipboard_set', args: { text } }));
      if (handoff.url) bridgeJobs.push(await bridgeStore.enqueue(owner, actor, { action: 'termux.open_url', args: { url: handoff.url } }));
    }
    const at = this.now();
    const next = { ...cur.value, status: 'reply_approved', updatedAt: at, history: [...(cur.value.history || []), { at, event: 'reply_approved_handoff' }].slice(-20) };
    const w = await this.a.compareAndSet(this.#k(owner, cur.value.id), cur.version, next);
    if (!w.ok) throw err('conflict', 'Concurrent lead update.', 409);
    return { lead: next, handoff, bridgeJobs, sent: false };
  }
}
