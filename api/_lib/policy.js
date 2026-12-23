// Phase F/G — SERVER-ENFORCED permission policy (deny by default). Frontend buttons are convenience only; every consequential action passes through authorize().
//  Level 1 autonomous · Level 2 bounded pre-authorisation (exact, narrow, user-created grants) · Level 3 explicit approval by the signed-in USER.
// A model/agent actor can NEVER satisfy Level 3, can never create or widen a grant, and can never change this table (it is code, not data).
import { createHash } from 'node:crypto';
import { hasSecretContent } from './project-inventory.js';
const e = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const sha = s => createHash('sha256').update(s).digest('hex');

export const LEVEL = Object.freeze({ AUTONOMOUS: 1, BOUNDED: 2, EXPLICIT: 3 });
/** Action → level. Anything not listed is DENIED. Frozen: no request field can add or relax an entry. */
export const ACTION_LEVELS = Object.freeze({
  // Level 1 — isolated, reversible, produces drafts/evidence only
  plan: 1, read_approved_file: 1, internal_analysis: 1, research: 1, code_in_isolated_workspace: 1, documentation: 1, draft: 1, checkpoint: 1,
  run_create: 1, run_plan: 1, run_step: 1, run_status: 1, run_reconcile: 1, run_pause: 1, run_resume: 1, run_cancel: 1, run_preview_edits: 1,
  notifications_list: 1, notifications_ack: 1, skills_read: 1, skills_search: 1, skills_propose: 1, skills_validate: 1, config_diagnose: 1,
  // Level 2 — only inside a user-created exact grant
  first_contact_send: 2, browser_operation_preapproved: 2,
  // Level 3 — explicit approval from the signed-in user, every time
  run_apply_edits: 3, apply_edits: 3, production_deploy: 3, public_publish: 3, spending: 3, account_settings: 3, credential_change: 3, destructive_operation: 3,
  share_private_data: 3, unapproved_external_communication: 3, client_reply_send: 3, skills_approve: 3, grant_create: 3, grant_revoke: 3, permission_change: 3
});
/** Rules no skill update, model output or request may modify. Skill updates that target these are refused by the skill store. */
export const PROTECTED_RULES = Object.freeze(['permission_policy', 'safety_policy', 'security_boundaries', 'core_instructions']);
const USER_KINDS = new Set(['user']);

/**
 * actor: { kind: 'user' | 'model' | 'system' } — derived by the SERVER (never from a request body).
 * Returns { allowed, level, reason, requires } and never throws for policy denials (callers decide how to respond).
 */
export function authorize({ action, actor, confirm = false, grantDecision = null } = {}) {
  const level = ACTION_LEVELS[action];
  if (!level) return { allowed: false, level: null, reason: 'Unknown action: denied by default.', requires: 'known_action' };
  const kind = actor?.kind || 'unknown';
  if (level === 1) return kind === 'unknown' ? { allowed: false, level, reason: 'Unidentified actor.', requires: 'identified_actor' } : { allowed: true, level, reason: 'Level 1: autonomous.' };
  if (level === 3) {
    if (!USER_KINDS.has(kind)) return { allowed: false, level, reason: 'Level 3 actions need the signed-in user. Models and system processes cannot approve them.', requires: 'user_confirmation' };
    if (confirm !== true) return { allowed: false, level, reason: 'Level 3 action: explicit confirmation required.', requires: 'user_confirmation' };
    return { allowed: true, level, reason: 'Explicit user approval.' };
  }
  // Level 2: a model/system may act ONLY when a matching, valid, user-created grant decision is supplied.
  if (!grantDecision?.allowed) return { allowed: false, level, reason: grantDecision?.reason || 'Level 2 needs a matching user-created grant.', requires: 'matching_grant' };
  return { allowed: true, level, reason: 'Within an exact user-created grant.', grantId: grantDecision.grantId };
}
export function enforce(args) { const d = authorize(args); if (!d.allowed) throw e('permission_denied', d.reason, 403); return d; }

// ---- Level 2: first-contact grant (narrow) ----
const PLACEHOLDER = /\{\{([a-z_]{1,30})\}\}/g;
const FIELD_OK = /^[^\n\r<>]{1,80}$/u;
const SAFE_FIELDS = new Set(['business_name', 'first_name', 'city']); // the only personalisation allowed inside a template
const PORTFOLIO_HOSTS = new Set(['tb-jewellery-official.vercel.app', 'srisvlnwallpapermanufacturer.vercel.app']);
export function validateTemplate(t) {
  const text = String(t ?? '');
  if (text.trim().length < 20 || text.length > 1200) throw e('invalid_template', 'Template must be 20–1200 characters.');
  if (hasSecretContent(text)) throw e('credential_like_content', 'Template contains credential-like content.', 422);
  const fields = [...text.matchAll(PLACEHOLDER)].map(m => m[1]); for (const f of fields) if (!SAFE_FIELDS.has(f)) throw e('invalid_template', `Placeholder {{${f}}} is not allowed (allowed: ${[...SAFE_FIELDS].join(', ')}).`);
  const withoutPlaceholders = text.replace(PLACEHOLDER, '');
  const links = withoutPlaceholders.match(/\b[a-z][a-z\d+.-]*:(?:\/\/)?[^\s<>()]+|\bwww\.[^\s<>()]+|(?:^|\s)\/\/[^\s<>()]+/gi) || [];
  for (const rawLink of links) {
    const link = rawLink.trim();
    if (link.startsWith('//')) throw e('invalid_template', 'Only the verified portfolio links are allowed in first-contact templates.');
    let url;
    try { url = new URL(link.toLowerCase().startsWith('www.') ? `https://${link}` : link); }
    catch { throw e('invalid_template', 'First-contact template contains an invalid link.'); }
    if (url.protocol !== 'https:' || !PORTFOLIO_HOSTS.has(url.hostname.toLowerCase()) ||
        url.username || url.password || (url.port && url.port !== '443')) {
      throw e('invalid_template', 'Only the verified portfolio links are allowed in first-contact templates.');
    }
  }
  return { text, fields: [...new Set(fields)] };
}
export function renderTemplate(template, vars = {}) {
  const { text, fields } = validateTemplate(template);
  for (const f of fields) { const v = vars[f]; if (typeof v !== 'string' || !FIELD_OK.test(v) || /https?:\/\/|www\./i.test(v)) throw e('invalid_field', `Value for {{${f}}} is missing or unsafe.`); }
  return text.replace(PLACEHOLDER, (_, f) => vars[f]);
}
export class PolicyStore {
  constructor(adapter) { this.a = adapter; }
  #gk(owner, id) { return `grant:${owner}:${id}`; }
  /** Grant creation is Level 3: only the signed-in user with confirm:true. The grant fixes template, category, channel, daily cap and expiry. */
  async createGrant(owner, actor, { template, recipientCategory, channel, maxPerDay = 10, ttlHours = 72, confirm = false, now = Date.now() }) {
    enforce({ action: 'grant_create', actor, confirm });
    const { text } = validateTemplate(template); const cat = String(recipientCategory || '').trim().toLowerCase(); if (!/^[a-z0-9 _-]{3,60}$/.test(cat)) throw e('invalid_category', 'Recipient category must be 3–60 simple characters.');
    const ch = String(channel || ''); if (!['instagram_dm', 'whatsapp', 'email'].includes(ch)) throw e('invalid_channel', 'Channel must be instagram_dm, whatsapp or email. Grants never cover other channels.');
    const cap = Math.min(Math.max(Math.floor(Number(maxPerDay) || 0), 1), 20); const ttl = Math.min(Math.max(Number(ttlHours) || 0, 1), 168);
    const g = { id: `grant-${sha(`${owner}:${text}:${cat}:${ch}:${now}`).slice(0, 12)}`, owner, templateSha256: sha(text), template: text, recipientCategory: cat, channel: ch, maxPerDay: cap, createdAt: now, expiresAt: now + ttl * 3600_000, revokedAt: null, sent: [] };
    const r = await this.a.putIfAbsent(this.#gk(owner, g.id), g); if (!r.ok) throw e('conflict', 'Grant collision.', 409); return this.#pub(g);
  }
  #pub(g) { const { sent, ...rest } = g; return { ...rest, sentToday: sent.filter(s => s.at > Date.now() - 86400_000).length }; }
  async list(owner) { return (await this.a.list(`grant:${owner}:`, 200)).map(r => this.#pub(r.value)); }
  async revoke(owner, actor, id, { confirm = false } = {}) {
    enforce({ action: 'grant_revoke', actor, confirm });
    for (let i = 0; i < 4; i++) { const r = await this.a.get(this.#gk(owner, id)); if (!r) throw e('not_found', 'Grant not found.', 404); const v = { ...r.value, revokedAt: Date.now() }; const w = await this.a.compareAndSet(this.#gk(owner, id), r.version, v); if (w.ok) return this.#pub(v); } throw e('conflict', 'Concurrent update.', 409);
  }
  /** Decide whether ONE first-contact message may be sent without per-message approval. Reserves the slot atomically (CAS) so concurrent calls cannot exceed the cap. Never sends anything; never claims a send. */
  async decideFirstContact(owner, { grantId, channel, recipientCategory, recipientId, vars, message, now = Date.now() }) {
    const deny = reason => ({ allowed: false, reason, requires: 'explicit_approval' });
    for (let i = 0; i < 5; i++) {
      const r = await this.a.get(this.#gk(owner, String(grantId || ''))); if (!r) return deny('No such grant.'); const g = r.value;
      if (g.revokedAt) return deny('Grant was revoked.'); if (g.expiresAt <= now) return deny('Grant expired.'); if (g.channel !== channel) return deny('Channel differs from the grant.');
      if (g.recipientCategory !== String(recipientCategory || '').trim().toLowerCase()) return deny('Recipient category differs from the grant.');
      let expected; try { expected = renderTemplate(g.template, vars || {}); } catch (x) { return deny(`Template could not be rendered safely (${x.code}).`); }
      if (typeof message !== 'string' || message !== expected) return deny('Message does not exactly match the approved sample.');
      const rid = sha(`${channel}:${String(recipientId || '').toLowerCase()}`).slice(0, 16); if (!recipientId) return deny('Recipient id required.');
      if (g.sent.some(s => s.rid === rid)) return deny('Recipient was already contacted; follow-ups and replies need explicit approval.');
      const today = g.sent.filter(s => s.at > now - 86400_000).length; if (today >= g.maxPerDay) return deny(`Daily cap of ${g.maxPerDay} reached.`);
      const last = g.sent.at(-1); if (last && now - last.at < 30_000) return deny('Sending too fast; wait at least 30 seconds between first-contact messages.');
      const next = { ...g, sent: [...g.sent, { rid, at: now, state: 'authorised_not_confirmed_sent' }].slice(-500) }; const w = await this.a.compareAndSet(this.#gk(owner, g.id), r.version, next);
      if (w.ok) return { allowed: true, grantId: g.id, reason: 'Exact approved sample, category, channel; within cap.', note: 'Authorisation only. The message is NOT sent by this call; report it as sent only if the sending integration confirms success.' };
    }
    return deny('Concurrent update; retry.');
  }
}

/** Never send credentials, cookies or session tokens to an AI provider. Returns the text or throws. */
export function assertProviderSafe(text) {
  const t = String(text ?? '');
  if (hasSecretContent(t) || /\b(cookie|set-cookie|authorization)\s*:\s*\S/i.test(t)) throw e('credential_in_prompt', 'Credential-, cookie- or token-like content was blocked from the AI request.', 422);
  return t;
}
